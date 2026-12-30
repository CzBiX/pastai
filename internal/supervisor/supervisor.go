package supervisor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

const (
	// stopTimeout is how long a daemon may take to exit.
	stopTimeout = 10 * time.Second
	// A daemon that keeps failing is started again after a growing delay.
	minDelay = time.Second
	maxDelay = 30 * time.Second
	// stableAfter is how long a daemon must have run for the delay to start over.
	stableAfter = time.Minute
)

// ErrNotRunning means that no supervisor runs for a data directory.
var ErrNotRunning = errors.New("the daemon is not running")

type Config struct {
	// Dir is the data directory; only one supervisor runs in it.
	Dir     string
	Version string
	// Daemon makes the command of the daemon, which calls Inherited.
	Daemon func() *exec.Cmd
	Log    *slog.Logger
}

// Status describes a supervisor and its daemon.
type Status struct {
	PID       int       `json:"pid"`
	Version   string    `json:"version"`
	StartedAt time.Time `json:"startedAt"`
	// Daemon is nil while none runs, because it failed and is started again later.
	Daemon *DaemonStatus `json:"daemon"`
	// Processes is the number of omp processes.
	Processes int `json:"processes"`
	Terminals int `json:"terminals"`
}

type DaemonStatus struct {
	Info
	PID       int       `json:"pid"`
	StartedAt time.Time `json:"startedAt"`
	// Ready: clients can connect.
	Ready bool `json:"ready"`
}

type supervisor struct {
	cfg       Config
	keeper    *Keeper
	startedAt time.Time
	quit      context.CancelFunc
	// restarts carries where to report how a restart went.
	restarts chan chan error

	mu     sync.Mutex
	daemon *DaemonStatus
}

// Run keeps a daemon running until ctx ends or Stop is called, then ends all
// processes. It fails when the first daemon does not get ready.
func Run(ctx context.Context, cfg Config) error {
	lock, err := acquire(cfg.Dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	path := socketPath(cfg.Dir)
	_ = os.Remove(path)
	listener, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return err
	}
	ctx, quit := context.WithCancel(ctx)
	defer quit()
	s := &supervisor{cfg: cfg, keeper: NewKeeper(), startedAt: time.Now(), quit: quit, restarts: make(chan chan error)}
	control := &http.Server{Handler: s.handler(), ErrorLog: slog.NewLogLogger(cfg.Log.Handler(), slog.LevelError)}
	go func() { _ = control.Serve(listener) }()
	defer control.Close()
	defer s.keeper.Close()
	return s.run(ctx)
}

func socketPath(dir string) string { return filepath.Join(dir, "supervisor.sock") }

// acquire takes the lock of a data directory, which ends with the process.
func acquire(dir string) (*os.File, error) {
	file, err := os.OpenFile(filepath.Join(dir, "supervisor.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errors.New("another pastai is already running")
		}
		return nil, err
	}
	return file, nil
}

func (s *supervisor) run(ctx context.Context) error {
	var asked chan error
	answer := func(err error) {
		if asked != nil {
			asked <- err
			asked = nil
		}
	}
	defer func() { answer(errors.New("the daemon was stopped")) }()
	served := false
	delay := minDelay
	for {
		started := time.Now()
		d, err := s.start()
		if err != nil {
			if !served {
				return err
			}
		} else {
			restart := false
			for running := true; running; {
				select {
				case <-ctx.Done():
					d.stop()
					return nil
				case info := <-d.ready:
					served = true
					s.setDaemon(func(status *DaemonStatus) { status.Info, status.Ready = info, true })
					answer(nil)
				case next := <-s.restarts:
					answer(errors.New("restarted again meanwhile"))
					asked, restart, running = next, true, false
					d.stop()
				case <-d.gone:
					running = false
				}
			}
			s.mu.Lock()
			s.daemon = nil
			s.mu.Unlock()
			if restart {
				delay = minDelay
				continue
			}
			if !served {
				return errors.New("the daemon did not start")
			}
			err = fmt.Errorf("%v: %s", d.cmd.ProcessState, d.stderr)
		}
		answer(fmt.Errorf("the new daemon did not start, it is tried again: %w", err))
		if time.Since(started) > stableAfter {
			delay = minDelay
		}
		s.cfg.Log.Error("the daemon ended, starting it again", "in", delay, "state", d.state())
		select {
		case <-ctx.Done():
			return nil
		case asked = <-s.restarts:
			delay = minDelay
		case <-time.After(delay):
			delay = min(2*delay, maxDelay)
		}
	}
}

func (s *supervisor) setDaemon(change func(*DaemonStatus)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	change(s.daemon)
}

// daemon is a running daemon.
type daemon struct {
	cmd    *exec.Cmd
	stderr *tail
	ready  chan Info
	// gone: it exited, and the keeper took its last messages.
	gone chan struct{}
}

func (s *supervisor) start() (*daemon, error) {
	in, daemonOut, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer daemonOut.Close()
	daemonIn, out, err := os.Pipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	defer daemonIn.Close()
	d := &daemon{cmd: s.cfg.Daemon(), stderr: &tail{}, ready: make(chan Info, 1), gone: make(chan struct{})}
	d.cmd.ExtraFiles = []*os.File{daemonIn, daemonOut}
	d.cmd.Stdout, d.cmd.Stderr = os.Stdout, tee{d.stderr}
	// A Ctrl+C in the terminal is for the supervisor, which stops the daemon.
	d.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	d.cmd.WaitDelay = grace
	conn := files{in, out}
	if err := d.cmd.Start(); err != nil {
		_ = conn.Close()
		return nil, err
	}
	s.mu.Lock()
	s.daemon = &DaemonStatus{PID: d.cmd.Process.Pid, StartedAt: time.Now()}
	s.mu.Unlock()

	served := make(chan struct{})
	go func() {
		defer close(served)
		s.keeper.serve(conn, func(body []byte) {
			var info Info
			_ = json.Unmarshal(body, &info)
			select {
			case d.ready <- info:
			default:
			}
		})
	}()
	go func() {
		defer close(d.gone)
		_ = d.cmd.Wait()
		select {
		case <-served:
		case <-time.After(grace):
			_ = conn.Close()
			<-served
		}
	}()
	return d, nil
}

func (d *daemon) stop() {
	_ = d.cmd.Process.Signal(syscall.SIGTERM)
	select {
	case <-d.gone:
	case <-time.After(stopTimeout):
		_ = syscall.Kill(-d.cmd.Process.Pid, syscall.SIGKILL)
		<-d.gone
	}
}

func (d *daemon) state() string {
	if d == nil {
		return "not started"
	}
	return d.cmd.ProcessState.String()
}

// tee also shows what the daemon logs. It goes on when nobody can read that.
type tee struct{ tail *tail }

func (t tee) Write(p []byte) (int, error) {
	_, _ = os.Stderr.Write(p)
	return t.tail.Write(p)
}

func (s *supervisor) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		status := Status{PID: os.Getpid(), Version: s.cfg.Version, StartedAt: s.startedAt}
		status.Processes, status.Terminals = s.keeper.Count()
		s.mu.Lock()
		if s.daemon != nil {
			daemon := *s.daemon
			status.Daemon = &daemon
		}
		s.mu.Unlock()
		_ = json.NewEncoder(w).Encode(status)
	})
	mux.HandleFunc("POST /restart", func(w http.ResponseWriter, r *http.Request) {
		result := make(chan error, 1)
		select {
		case s.restarts <- result:
		case <-r.Context().Done():
			return
		}
		select {
		case err := <-result:
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
			}
		case <-r.Context().Done():
		}
	})
	mux.HandleFunc("POST /stop", func(http.ResponseWriter, *http.Request) { s.quit() })
	return mux
}

func request(ctx context.Context, dir, method, path string) ([]byte, error) {
	transport := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			conn, err := new(net.Dialer).DialContext(ctx, "unix", socketPath(dir))
			if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED) {
				return nil, ErrNotRunning
			}
			return conn, err
		},
	}
	r, err := http.NewRequestWithContext(ctx, method, "http://supervisor"+path, nil)
	if err != nil {
		return nil, err
	}
	response, err := (&http.Client{Transport: transport}).Do(r)
	if err != nil {
		if errors.Is(err, ErrNotRunning) {
			return nil, ErrNotRunning
		}
		return nil, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err == nil && response.StatusCode != http.StatusOK {
		err = errors.New(string(body))
	}
	return body, err
}

// GetStatus asks the supervisor of a data directory how it is.
func GetStatus(ctx context.Context, dir string) (Status, error) {
	var status Status
	body, err := request(ctx, dir, http.MethodGet, "/status")
	if err == nil {
		err = json.Unmarshal(body, &status)
	}
	return status, err
}

// Restart replaces the daemon and waits until the new one is ready. The omp
// processes and terminals keep running.
func Restart(ctx context.Context, dir string) error {
	_, err := request(ctx, dir, http.MethodPost, "/restart")
	return err
}

// Stop ends the daemon, the omp processes, the terminals and the supervisor, and
// waits for it.
func Stop(ctx context.Context, dir string) error {
	if _, err := request(ctx, dir, http.MethodPost, "/stop"); err != nil {
		return err
	}
	for {
		if lock, err := acquire(dir); err == nil {
			return lock.Close()
		}
		select {
		case <-ctx.Done():
			return errors.New("the daemon does not stop")
		case <-time.After(50 * time.Millisecond):
		}
	}
}
