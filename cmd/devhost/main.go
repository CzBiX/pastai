// Command devhost serves pastai with a scripted fake model and a throwaway omp
// agent directory, to work on the web app without a provider.
package main

import (
	"flag"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"pastai/internal/fakemodel"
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

func main() {
	listen := flag.String("listen", "127.0.0.1:7718", "address to listen on")
	approve := flag.Bool("approve", false, "ask before every tool call")
	dir := flag.String("dir", "", "directory to keep data in; a temporary one by default")
	flag.Parse()
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	if err := run(*listen, *dir, *approve, logger); err != nil {
		logger.Error("devhost failed", "err", err)
		os.Exit(1)
	}
}

func run(listen, root string, approve bool, logger *slog.Logger) error {
	if root == "" {
		temp, err := os.MkdirTemp("", "pastai-dev-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(temp)
		root = temp
	}
	project := filepath.Join(root, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		return err
	}
	// Session directories are named after resolved paths.
	project, err := filepath.EvalSymlinks(project)
	if err != nil {
		return err
	}
	root = filepath.Dir(project)
	agentDir := filepath.Join(root, "agent")
	model := httptest.NewServer(fakemodel.Handler())
	defer model.Close()
	// So that the prompt "limit: <n>" of the fake model shows a long wait.
	config := "retry:\n  waitForUsageReset: true\n"
	if approve {
		config += "tools:\n  approvalMode: always-ask\n"
	}
	if err := fakemodel.WriteAgentDir(agentDir, model.URL, config); err != nil {
		return err
	}
	env := append(os.Environ(), "PI_CODING_AGENT_DIR="+agentDir)
	path, err := omp.Find(env)
	if err != nil {
		return err
	}
	db, err := store.Open(filepath.Join(root, "pastai.db"))
	if err != nil {
		return err
	}
	defer db.Close()
	keeper := supervisor.NewKeeper()
	defer keeper.Close()
	processes, err := keeper.Connect()
	if err != nil {
		return err
	}
	terminals := terminal.New(terminal.Config{Env: env, Processes: processes, Log: logger})
	sessions := hub.New(hub.Config{
		Omp: path, Env: env, Processes: processes, Terminals: terminals, Dirs: omp.ResolveDirs(omp.Getenv(env), root), Store: db, Data: root, IdleTimeout: 10 * time.Minute, Log: logger,
	})
	defer sessions.Close()
	// Before the hub, which closes the connection to the supervisor.
	defer terminals.Close()
	// Without git, files work and changes do not.
	gitPath, _ := omp.LookPath(env, "git")
	repositories := git.New(git.Config{Path: gitPath, Env: env})
	api := server.New(server.Config{
		Hub: sessions, Files: files.New(files.Config{Git: repositories}), Git: repositories, Terminals: terminals,
		Store: db, Web: web.FS(), Version: "devhost", Log: logger, PairToken: os.Getenv("PASTAI_PAIR_TOKEN"),
		Development: true,
	})
	defer api.Close()
	if err := sessions.AddWorkspace(project); err != nil {
		return err
	}

	logger.Info("devhost is starting", "project", project, "pair", "http://"+listen+"/#pair="+api.PairToken())
	webServer := &http.Server{Addr: listen, Handler: api.Handler(), ErrorLog: slog.NewLogLogger(logger.Handler(), slog.LevelError)}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	failed := make(chan error, 1)
	go func() { failed <- webServer.ListenAndServe() }()
	select {
	case <-stop:
		return nil
	case err := <-failed:
		return err
	}
}
