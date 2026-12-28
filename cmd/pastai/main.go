// Command pastai is the daemon that serves omp sessions to browsers.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"pastai/internal/hub"
	"pastai/internal/omp"
	"pastai/internal/server"
	"pastai/internal/store"
	"pastai/web"
)

var version = "dev"

const usage = `Usage:
  pastai [serve] [options]  Start the daemon
  pastai pair [--new]       Show the current pairing links; --new replaces them
  pastai version

Options:
`

func main() {
	args := os.Args[1:]
	command := "serve"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		command, args = args[0], args[1:]
	}
	var err error
	switch command {
	case "serve":
		err = serve(args)
	case "pair":
		err = pair(args)
	case "version":
		fmt.Println(version)
	default:
		err = fmt.Errorf("unknown command: %s", command)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "pastai:", err)
		os.Exit(1)
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func dataDir() (string, error) {
	if dir := os.Getenv("PASTAI_HOME"); dir != "" {
		return filepath.Abs(dir)
	}
	home, err := os.UserHomeDir()
	return filepath.Join(home, ".pastai"), err
}

func serve(args []string) error {
	flags := flag.NewFlagSet("pastai", flag.ExitOnError)
	flags.Usage = func() {
		fmt.Fprint(flags.Output(), usage)
		flags.PrintDefaults()
	}
	listen := flags.String("listen", env("PASTAI_LISTEN", "127.0.0.1:7717"), "listen address (PASTAI_LISTEN)")
	publicURL := flags.String("public-url", env("PASTAI_PUBLIC_URL", ""), "HTTPS address of the reverse proxy, used in pairing links (PASTAI_PUBLIC_URL)")
	idle := flags.Duration("idle-timeout", 10*time.Minute, "how long a session is idle before its omp process stops")
	_ = flags.Parse(args)
	if flags.NArg() > 0 {
		return fmt.Errorf("unexpected argument: %s", flags.Arg(0))
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))

	dir, err := dataDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	admin, err := listenAdmin(filepath.Join(dir, "pastai.sock"))
	if err != nil {
		return err
	}
	defer admin.Close()
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		return err
	}
	defer listener.Close()

	environ, err := omp.ShellEnv(ctx)
	if err != nil {
		log.Warn("could not read the login shell environment, using the daemon's own", "err", err)
	}
	ompPath, err := omp.Find(environ)
	if err != nil {
		return errors.New("omp not found in PATH, install it first")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	db, err := store.Open(filepath.Join(dir, "pastai.db"))
	if err != nil {
		return err
	}
	defer db.Close()

	sessions := hub.New(hub.Config{
		Omp: ompPath, Env: environ, Dirs: omp.ResolveDirs(omp.Getenv(environ), home),
		Store: db, Data: dir, IdleTimeout: *idle, Log: log,
	})
	api := server.New(server.Config{Hub: sessions, Store: db, Web: web.FS(), Version: version, Log: log})

	meta := links{Public: strings.TrimRight(*publicURL, "/"), Local: localURL(listener.Addr().(*net.TCPAddr))}
	adminMux := http.NewServeMux()
	adminMux.Handle("/token", api.AdminHandler())
	adminMux.HandleFunc("GET /links", func(w http.ResponseWriter, r *http.Request) { _ = json.NewEncoder(w).Encode(meta) })
	adminServer := &http.Server{Handler: adminMux}
	webServer := &http.Server{Handler: api.Handler(), ReadHeaderTimeout: 10 * time.Second}
	failed := make(chan error, 2)
	go func() { failed <- adminServer.Serve(admin) }()
	go func() { failed <- webServer.Serve(listener) }()

	fmt.Printf("pastai is listening on %s\n", meta.Local)

	select {
	case <-ctx.Done():
		err = nil
	case err = <-failed:
	}
	// A second signal kills at once.
	stop()
	api.Close()
	sessions.Close()
	_ = webServer.Close()
	_ = adminServer.Close()
	return err
}

// listenAdmin opens the control socket, which also keeps a second daemon from
// using the same data directory.
func listenAdmin(path string) (net.Listener, error) {
	if conn, err := net.DialTimeout("unix", path, time.Second); err == nil {
		conn.Close()
		return nil, errors.New("another pastai is already running")
	}
	_ = os.Remove(path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	return listener, os.Chmod(path, 0o600)
}

// localURL is the address to open on this machine. Startup output and pairing
// links share it because browsers keep device credentials per origin.
func localURL(addr *net.TCPAddr) string {
	if addr.IP.IsLoopback() || addr.IP.IsUnspecified() {
		return fmt.Sprintf("http://localhost:%d", addr.Port)
	}
	return "http://" + addr.String()
}

type links struct {
	Public string `json:"public"`
	Local  string `json:"local"`
}

func (l links) print(token string) {
	fmt.Println("To pair a new device, open a link:")
	if l.Public != "" {
		fmt.Printf("  %s/#pair=%s\n", l.Public, token)
	}
	fmt.Printf("  %s/#pair=%s\n", l.Local, token)
}

func pair(args []string) error {
	flags := flag.NewFlagSet("pastai pair", flag.ExitOnError)
	rotate := flags.Bool("new", false, "replace the pairing code; the old one stops working immediately")
	_ = flags.Parse(args)
	dir, err := dataDir()
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "unix", filepath.Join(dir, "pastai.sock"))
		},
	}}
	fetch := func(method, path string, out any) error {
		request, err := http.NewRequest(method, "http://pastai"+path, nil)
		if err != nil {
			return err
		}
		response, err := client.Do(request)
		if err != nil {
			return errors.New("the daemon is not running")
		}
		defer response.Body.Close()
		return json.NewDecoder(response.Body).Decode(out)
	}
	method := http.MethodGet
	if *rotate {
		method = http.MethodPost
	}
	var l links
	var answer struct{ Token string }
	if err := fetch(http.MethodGet, "/links", &l); err != nil {
		return err
	}
	if err := fetch(method, "/token", &answer); err != nil {
		return err
	}
	l.print(answer.Token)
	return nil
}
