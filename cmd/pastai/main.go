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
	"slices"
	"strings"
	"syscall"
	"time"

	"pastai/internal/files"
	"pastai/internal/git"
	"pastai/internal/hub"
	"pastai/internal/omp"
	"pastai/internal/server"
	"pastai/internal/store"
	"pastai/internal/supervisor"
	"pastai/internal/terminal"
	"pastai/web"
)

var version = "dev"

const usage = `Usage:
  pastai                           Show this help
  pastai serve [options]           Run in the foreground; "serve" can be left out before options
  pastai daemon start [options]    Run in the background
  pastai daemon restart [--if-running]
                                   Restart the daemon; omp sessions and terminals keep running.
                                   Starts it when it is not running, unless --if-running is given
  pastai daemon stop               Stop the daemon, all omp sessions and terminals
  pastai daemon status [--json]    Show whether the daemon runs, and where
  pastai pair [--new]              Show the current pairing links; --new replaces them
  pastai version

Options:
`

// daemonCommand is how the supervisor runs the daemon.
const daemonCommand = "internal-daemon"

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		args = []string{"--help"}
	}
	command := "serve"
	if !strings.HasPrefix(args[0], "-") {
		command, args = args[0], args[1:]
	}
	var err error
	switch command {
	case "serve":
		err = supervise(args)
	case daemonCommand:
		err = serve(args)
	case "daemon":
		err = manage(args)
	case "pair":
		err = pair(args)
	case "version":
		fmt.Println(version)
	default:
		err = fmt.Errorf("unknown command: %s", command)
	}
	if err != nil {
		if command == "serve" || command == daemonCommand {
			// Their output is the log; that of other commands is for the user.
			slog.New(slog.NewTextHandler(os.Stderr, nil)).Error("pastai failed", "err", err)
		} else {
			fmt.Fprintln(os.Stderr, "pastai:", err)
		}
		os.Exit(1)
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

// dataDir returns the data directory, creating it when needed.
func dataDir() (string, error) {
	dir := os.Getenv("PASTAI_HOME")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, ".pastai")
	}
	dir, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	return dir, os.MkdirAll(dir, 0o700)
}

// serve is the daemon. The supervisor starts it, and starts it again when it ends.
func serve(args []string) error {
	dir, err := dataDir()
	if err != nil {
		return err
	}
	o, err := parseOptions(dir, args)
	if err != nil {
		return err
	}
	processes, err := supervisor.Inherited()
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))

	admin, err := listenAdmin(filepath.Join(dir, "pastai.sock"))
	if err != nil {
		return err
	}
	defer admin.Close()
	var listeners []net.Listener
	var urls []string
	for _, address := range o.listen {
		listener, err := net.Listen("tcp", address)
		if err != nil {
			return err
		}
		defer listener.Close()
		listeners = append(listeners, listener)
		// 127.0.0.1 and ::1 have the same URL.
		if url := localURL(listener.Addr().(*net.TCPAddr)); !slices.Contains(urls, url) {
			urls = append(urls, url)
		}
	}

	environ, err := omp.ShellEnv(ctx)
	if err != nil {
		log.Warn("the environment of the login shell may be incomplete", "err", err)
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

	terminals := terminal.New(terminal.Config{Env: environ, Processes: processes, Log: log})
	sessions := hub.New(hub.Config{
		Omp: ompPath, Env: environ, Processes: processes, Terminals: terminals, Dirs: omp.ResolveDirs(omp.Getenv(environ), home),
		Store: db, Data: dir, IdleTimeout: o.idle, Log: log,
	})
	// Without git, files work and changes do not.
	gitPath, _ := omp.LookPath(environ, "git")
	repositories := git.New(git.Config{Path: gitPath, Env: environ})
	api := server.New(server.Config{
		Hub: sessions, Files: files.New(files.Config{Git: repositories}), Git: repositories, Terminals: terminals,
		Store: db, Web: web.FS(), Version: version, Log: log,
		// Only `just build` sets a version.
		Development: version == "dev",
	})

	meta := links{Public: strings.TrimRight(o.publicURL, "/"), Local: urls}
	adminMux := http.NewServeMux()
	adminMux.Handle("/token", api.AdminHandler())
	adminMux.HandleFunc("GET /links", func(w http.ResponseWriter, r *http.Request) { _ = json.NewEncoder(w).Encode(meta) })
	errorLog := slog.NewLogLogger(log.Handler(), slog.LevelError)
	adminServer := &http.Server{Handler: adminMux, ErrorLog: errorLog}
	webServer := &http.Server{Handler: api.Handler(), ReadHeaderTimeout: 10 * time.Second, ErrorLog: errorLog}
	failed := make(chan error, 1+len(listeners))
	go func() { failed <- adminServer.Serve(admin) }()
	for _, listener := range listeners {
		go func() { failed <- webServer.Serve(listener) }()
	}

	log.Info("pastai is listening", "urls", strings.Join(urls, ", "))
	processes.Ready(supervisor.Info{Version: version, URL: urls[0], Others: urls[1:]})

	select {
	case <-ctx.Done():
		err = nil
	case err = <-failed:
	case <-processes.Done():
		err = errors.New("the supervisor is gone")
	}
	// A second signal kills at once.
	stop()
	api.Close()
	// Before the hub, which closes the connection to the supervisor.
	terminals.Close()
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

// localURL is the address to open for a listener. Startup output and pairing
// links share it because browsers keep device credentials per origin.
func localURL(addr *net.TCPAddr) string {
	if addr.IP.IsLoopback() || addr.IP.IsUnspecified() {
		return fmt.Sprintf("http://localhost:%d", addr.Port)
	}
	return "http://" + addr.String()
}

type links struct {
	Public string   `json:"public"`
	Local  []string `json:"local"`
}

func (l links) print(token string) {
	fmt.Println("To pair a new device, open a link:")
	if l.Public != "" {
		fmt.Printf("  %s/#pair=%s\n", l.Public, token)
	}
	for _, url := range l.Local {
		fmt.Printf("  %s/#pair=%s\n", url, token)
	}
	fmt.Println("\nOr open Pastai at any other address and enter the token:")
	fmt.Printf("  %s\n", token)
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
