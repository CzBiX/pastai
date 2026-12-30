package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"pastai/internal/supervisor"
)

const (
	startTimeout = time.Minute
	stopTimeout  = 30 * time.Second
)

// supervise runs the supervisor, which runs the daemon with the same options.
func supervise(args []string) error {
	dir, err := dataDir()
	if err != nil {
		return err
	}
	if _, err := parseOptions(dir, args); err != nil {
		return err
	}
	// Looked up once: a restart runs whatever is installed at this path by then.
	program, err := os.Executable()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	// Without this, output that nobody reads any more would end the supervisor, and
	// all sessions. Ignoring the signal would pass on to omp.
	signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE)
	return supervisor.Run(ctx, supervisor.Config{
		Dir: dir, Version: version, Log: slog.New(slog.NewTextHandler(os.Stderr, nil)),
		Daemon: func() *exec.Cmd { return exec.Command(program, append([]string{daemonCommand}, args...)...) },
	})
}

// manage runs pastai daemon.
func manage(args []string) error {
	if len(args) == 0 {
		return errors.New("usage: pastai daemon start|restart|stop|status")
	}
	command, args := args[0], args[1:]
	if command == "start" {
		return startDaemon(args)
	}
	flags := flag.NewFlagSet("pastai daemon "+command, flag.ExitOnError)
	asJSON, ifRunning := new(bool), new(bool)
	switch command {
	case "status":
		asJSON = flags.Bool("json", false, "print JSON")
	case "restart":
		ifRunning = flags.Bool("if-running", false, "do nothing when the daemon is not running, instead of starting it")
	}
	_ = flags.Parse(args)
	if flags.NArg() > 0 {
		return fmt.Errorf("unexpected argument: %s", flags.Arg(0))
	}
	dir, err := dataDir()
	if err != nil {
		return err
	}
	switch command {
	case "restart":
		// Checked first: the running daemon stops before the new one reads it.
		if _, err := readConfig(filepath.Join(dir, configFile)); err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(context.Background(), startTimeout)
		defer cancel()
		err := supervisor.Restart(ctx, dir)
		if errors.Is(err, supervisor.ErrNotRunning) {
			if *ifRunning {
				fmt.Println("pastai is not running")
				return nil
			}
			return startDaemon(nil)
		}
		if err != nil {
			return err
		}
		return showStatus(ctx, dir, false)
	case "stop":
		ctx, cancel := context.WithTimeout(context.Background(), stopTimeout)
		defer cancel()
		if err := supervisor.Stop(ctx, dir); err != nil {
			return err
		}
		fmt.Println("pastai stopped")
		return nil
	case "status":
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return showStatus(ctx, dir, *asJSON)
	}
	return fmt.Errorf("unknown command: daemon %s", command)
}

func showStatus(ctx context.Context, dir string, asJSON bool) error {
	status, err := supervisor.GetStatus(ctx, dir)
	if err != nil {
		return err
	}
	if asJSON {
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		return encoder.Encode(status)
	}
	switch d := status.Daemon; {
	case d == nil:
		fmt.Println("pastai failed and is started again shortly")
	case !d.Ready:
		fmt.Printf("pastai is starting (pid %d)\n", d.PID)
	default:
		fmt.Printf("pastai is running on %s\n", addresses(d.Info))
		fmt.Printf("  daemon        %s, pid %d, up %s\n", d.Version, d.PID, time.Since(d.StartedAt).Round(time.Second))
	}
	fmt.Printf("  supervisor    %s, pid %d, up %s\n", status.Version, status.PID, time.Since(status.StartedAt).Round(time.Second))
	fmt.Printf("  omp processes %d\n", status.Processes)
	fmt.Printf("  terminals     %d\n", status.Terminals)
	return nil
}

func addresses(info supervisor.Info) string {
	return strings.Join(append([]string{info.URL}, info.Others...), ", ")
}

// startDaemon runs pastai serve in the background and waits until it is ready.
func startDaemon(args []string) error {
	dir, err := dataDir()
	if err != nil {
		return err
	}
	if _, err := parseOptions(dir, args); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), startTimeout)
	defer cancel()
	if _, err := supervisor.GetStatus(ctx, dir); !errors.Is(err, supervisor.ErrNotRunning) {
		if err != nil {
			return err
		}
		return errors.New("already running; to change its options, edit " + filepath.Join(dir, configFile) + " and use pastai daemon restart, or use pastai daemon stop first")
	}
	program, err := os.Executable()
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "daemon.log")
	log, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer log.Close()
	begin, err := log.Seek(0, io.SeekEnd)
	if err != nil {
		return err
	}
	cmd := exec.Command(program, append([]string{"serve"}, args...)...)
	cmd.Stdout, cmd.Stderr = log, log
	// It must not keep the current directory in use, and PASTAI_HOME can be relative.
	cmd.Dir, cmd.Env = "/", append(os.Environ(), "PASTAI_HOME="+dir)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()
	for {
		status, err := supervisor.GetStatus(ctx, dir)
		if err == nil && status.Daemon != nil && status.Daemon.Ready {
			fmt.Printf("pastai is listening on %s\nlog: %s\n", addresses(status.Daemon.Info), path)
			return nil
		}
		select {
		case <-exited:
			said, _ := io.ReadAll(io.NewSectionReader(log, begin, 64<<10))
			return fmt.Errorf("the daemon did not start:\n%s", strings.TrimSpace(string(said)))
		case <-ctx.Done():
			return fmt.Errorf("the daemon is still not ready, see %s", path)
		case <-time.After(100 * time.Millisecond):
		}
	}
}
