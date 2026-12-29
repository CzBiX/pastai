package supervisor

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The test binary also is the daemon that Run starts.
func TestMain(m *testing.M) {
	if dir := os.Getenv("SUPERVISOR_TEST_DAEMON"); dir != "" {
		testDaemon(dir)
		return
	}
	os.Exit(m.Run())
}

// testDaemon keeps one process and reports its pid as its URL.
func testDaemon(dir string) {
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM)
	c, err := Inherited()
	if err != nil {
		panic(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "broken")); err == nil {
		fmt.Fprintln(os.Stderr, "broken on purpose")
		os.Exit(1)
	}
	var state string
	if held := c.Held(); len(held) > 0 {
		state = string(held[0].State)
	} else {
		p := c.Start(Spec{Path: "/bin/sh", Args: []string{"-c", "echo $$; exec cat"}, Dir: "/"})
		buffer := make([]byte, 100)
		n, _ := p.Read(buffer)
		state = strings.TrimSpace(string(buffer[:n]))
		p.Save(int64(n), []byte(state))
	}
	c.Ready(Info{URL: state})
	select {
	case <-stop:
	case <-c.Done():
	}
	c.Close()
}

func connected(t *testing.T, k *Keeper) *Client {
	t.Helper()
	c, err := k.Connect()
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func readN(t *testing.T, r io.Reader, n int) string {
	t.Helper()
	data := make([]byte, n)
	if _, err := io.ReadFull(r, data); err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestProcessOutlivesClient(t *testing.T) {
	k := NewKeeper()
	defer k.Close()
	cat := Spec{Path: "/bin/cat", Dir: "/"}
	c := connected(t, k)
	p := c.Start(cat)
	unsaved := c.Start(cat)
	_, _ = unsaved.Write([]byte("x"))
	readN(t, unsaved, 1)
	_, _ = p.Write([]byte("one two three"))
	readN(t, p, 13)
	// In the middle of what came at once.
	p.Save(4, []byte("state"))
	// Written right before leaving: it still arrives.
	_, _ = p.Write([]byte(" four"))
	c.Close()

	c = connected(t, k)
	held := c.Held()
	if len(held) != 1 {
		t.Fatalf("%d processes held, want only the one with a state", len(held))
	}
	p = held[0]
	if string(p.State) != "state" || p.Offset != 4 {
		t.Fatalf("held: %q at %d", p.State, p.Offset)
	}
	if text := readN(t, p, 14); text != "two three four" {
		t.Fatalf("output after the state: %q", text)
	}
	_ = p.Close()
	if rest, err := io.ReadAll(p); err != nil || len(rest) > 0 {
		t.Fatalf("after the end: %q, %v", rest, err)
	}
	c.Close()
	if c = connected(t, k); len(c.Held()) != 0 {
		t.Fatal("an ended process is held")
	}
	c.Close()
}

func TestEndReachesChildren(t *testing.T) {
	k := NewKeeper()
	defer k.Close()
	c := connected(t, k)
	defer c.Close()
	// Neither the process nor its child listens to SIGTERM.
	p := c.Start(Spec{Path: "/bin/sh", Args: []string{"-c", "trap '' TERM; sleep 100 & echo $!; wait; sleep 100"}, Dir: "/", Env: os.Environ()})
	var child int
	if _, err := fmt.Fscan(p, &child); err != nil {
		t.Fatal(err)
	}
	_ = p.Close()
	_, _ = io.ReadAll(p)
	for range 100 {
		if syscall.Kill(child, 0) != nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the child still runs")
}

func TestFailedStart(t *testing.T) {
	k := NewKeeper()
	defer k.Close()
	c := connected(t, k)
	defer c.Close()
	for want, spec := range map[string]Spec{
		"no such file": {Path: "/does/not/exist", Dir: "/"},
		"oops":         {Path: "/bin/sh", Args: []string{"-c", "echo oops >&2; exit 1"}, Dir: "/"},
	} {
		p := c.Start(spec)
		if _, err := io.ReadAll(p); err != nil || !strings.Contains(p.Stderr(), want) {
			t.Errorf("stderr = %q, %v, want %q", p.Stderr(), err, want)
		}
	}
}

func TestSupervisor(t *testing.T) {
	// The path of a socket is short.
	dir, err := os.MkdirTemp("/tmp", "pastai-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	config := Config{
		Dir: dir, Log: slog.New(slog.NewTextHandler(t.Output(), nil)),
		Daemon: func() *exec.Cmd {
			cmd := exec.Command(os.Args[0])
			cmd.Env = append(os.Environ(), "SUPERVISOR_TEST_DAEMON="+dir)
			return cmd
		},
	}
	if _, err := GetStatus(ctx, dir); err != ErrNotRunning {
		t.Fatalf("status without a supervisor: %v", err)
	}
	ended := make(chan error, 1)
	go func() { ended <- Run(ctx, config) }()
	// ready waits for a daemon other than the one with pid old.
	ready := func(old int) Status {
		t.Helper()
		for {
			status, err := GetStatus(ctx, dir)
			if err == nil && status.Daemon != nil && status.Daemon.Ready && status.Daemon.PID != old {
				return status
			}
			select {
			case err := <-ended:
				t.Fatalf("the supervisor ended: %v", err)
			case <-ctx.Done():
				t.Fatalf("no daemon: %+v, %v", status, err)
			case <-time.After(20 * time.Millisecond):
			}
		}
	}
	first := ready(0)
	if err := Run(ctx, config); err == nil {
		t.Fatal("a second supervisor runs in the same directory")
	}

	same := func(what string, status Status) {
		t.Helper()
		if status.PID != first.PID || status.Processes != 1 || status.Daemon.URL != first.Daemon.URL {
			t.Fatalf("after %s: %+v %+v, before: %+v %+v", what, status, status.Daemon, first, first.Daemon)
		}
	}
	if err := Restart(ctx, dir); err != nil {
		t.Fatal(err)
	}
	second := ready(first.Daemon.PID)
	same("a restart", second)
	_ = syscall.Kill(second.Daemon.PID, syscall.SIGKILL)
	third := ready(second.Daemon.PID)
	same("a crash", third)

	// A daemon that does not start any more costs no process either.
	broken := filepath.Join(dir, "broken")
	if err := os.WriteFile(broken, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Restart(ctx, dir); err == nil || !strings.Contains(err.Error(), "broken on purpose") {
		t.Fatalf("restart into a broken daemon: %v", err)
	}
	_ = os.Remove(broken)
	same("a failed restart", ready(third.Daemon.PID))

	var process int
	_, _ = fmt.Sscan(first.Daemon.URL, &process)
	if err := Stop(ctx, dir); err != nil {
		t.Fatal(err)
	}
	if err := <-ended; err != nil {
		t.Fatal(err)
	}
	if err := syscall.Kill(process, 0); err != syscall.ESRCH {
		t.Fatalf("the process outlived the supervisor: %v", err)
	}
}

func inTerminal(script string) Spec {
	return Spec{Path: "/bin/sh", Args: []string{"-c", script}, Dir: "/", Env: os.Environ(), PTY: &Size{Cols: 80, Rows: 24}}
}

// readUntil returns the output up to a text.
func readUntil(t *testing.T, r io.Reader, text string) string {
	t.Helper()
	var out strings.Builder
	buffer := make([]byte, 4096)
	for !strings.Contains(out.String(), text) {
		n, err := r.Read(buffer)
		if err != nil {
			t.Fatalf("no %q in %q: %v", text, out.String(), err)
		}
		out.Write(buffer[:n])
	}
	return out.String()
}

func TestTerminal(t *testing.T) {
	k := NewKeeper()
	defer k.Close()
	c := connected(t, k)
	p := c.Start(inTerminal("stty size; read x; stty size; read x; echo last; exit 3"))
	readUntil(t, p, "24 80")
	p.Save(3, []byte("state"))
	p.Resize(Size{Cols: 100, Rows: 30})
	_, _ = p.Write([]byte("\n"))
	readUntil(t, p, "30 100")
	if group := p.Foreground(); group != 0 {
		t.Errorf("foreground: %d, want its own", group)
	}
	c.Close()

	c = connected(t, k)
	defer c.Close()
	p = c.Held()[0]
	if !p.PTY || p.Offset != 3 || p.End != int64(len("24 80\r\n\r\n30 100\r\n")) {
		t.Fatalf("held: %+v", p)
	}
	readUntil(t, p, "30 100")
	_, _ = p.Write([]byte("\n"))
	if rest, err := io.ReadAll(p); err != nil || !strings.HasSuffix(string(rest), "last\r\n") {
		t.Errorf("the end: %q, %v", rest, err)
	}
	if exit := p.Exit(); exit == nil || *exit != (Exit{Code: 3}) {
		t.Errorf("exit: %+v", exit)
	}
}

// A program that floods its terminal while no daemon saves what it wrote is
// blocked, and goes on when one does.
func TestFloodWaits(t *testing.T) {
	k := NewKeeper()
	defer k.Close()
	c := connected(t, k)
	p := c.Start(inTerminal("echo start; read x; yes | head -c 6000000; echo done; read x"))
	readUntil(t, p, "start")
	p.Save(0, []byte("state"))
	_, _ = p.Write([]byte("\n"))
	c.Close()

	held := func() (total int) {
		k.mu.Lock()
		defer k.mu.Unlock()
		for _, p := range k.processes {
			for _, data := range p.output {
				total += len(data)
			}
			if total != p.unsaved {
				t.Fatalf("%d bytes held, %d counted", total, p.unsaved)
			}
		}
		return total
	}
	for deadline := time.Now().Add(20 * time.Second); held() <= maxUnsaved; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("only %d bytes arrived", held())
		}
	}
	time.Sleep(200 * time.Millisecond)
	if total := held(); total > maxUnsaved+64<<10 {
		t.Fatalf("%d bytes held", total)
	}

	c = connected(t, k)
	defer c.Close()
	p = c.Held()[0]
	buffer, end, saved, read := make([]byte, 64<<10), "", int64(0), int64(0)
	for !strings.Contains(end, "done") {
		n, err := p.Read(buffer)
		if err != nil {
			t.Fatal(err)
		}
		read += int64(n)
		end = (end + string(buffer[:n]))[max(0, len(end)+n-10):]
		if read-saved > 100<<10 {
			saved = read
			p.Save(saved, []byte("state"))
		}
	}
	// Each line break takes two bytes there.
	if want := int64(9_000_000); read < want || read > want+100 {
		t.Errorf("%d bytes arrived, want %d", read, want)
	}
}

// Ending a terminal hangs up on the shell and its jobs, which have groups of their
// own, and kills a job that ignores that.
func TestEndTerminal(t *testing.T) {
	for name, job := range map[string]string{
		"hangup":  "sleep 100",
		"ignored": `/bin/sh -c 'trap "" HUP TERM; while :; do sleep 1; done'`,
	} {
		t.Run(name, func(t *testing.T) {
			k := NewKeeper()
			defer k.Close()
			c := connected(t, k)
			defer c.Close()
			p := c.Start(Spec{Path: "/bin/sh", Args: []string{"-i"}, Dir: "/", Env: append(os.Environ(), "PS1=ready$ ", "ENV="), PTY: &Size{Cols: 80, Rows: 24}})
			readUntil(t, p, "ready$ ")
			_, _ = p.Write([]byte(job + "\n"))
			group := 0
			for deadline := time.Now().Add(5 * time.Second); group == 0; time.Sleep(10 * time.Millisecond) {
				if group = p.Foreground(); time.Now().After(deadline) {
					t.Fatal("no job in the foreground")
				}
			}
			// Its trap needs a moment.
			time.Sleep(200 * time.Millisecond)
			_ = p.Close()
			_, _ = io.ReadAll(p)
			if exit := p.Exit(); exit == nil || exit.Code == 0 {
				t.Errorf("exit: %+v", exit)
			}
			for range 200 {
				if syscall.Kill(-group, 0) == syscall.ESRCH {
					return
				}
				time.Sleep(20 * time.Millisecond)
			}
			t.Fatal("the job still runs")
		})
	}
}

// Nobody else could continue the program of a terminal, or the job that a closed
// shell leaves stopped.
func TestStoppedTerminal(t *testing.T) {
	k := NewKeeper()
	defer k.Close()
	c := connected(t, k)
	defer c.Close()
	size := &Size{Cols: 80, Rows: 24}

	p := c.Start(Spec{
		Path: "/bin/sh", Args: []string{"-c", `trap 'echo saved; exit 3' HUP; echo ready; kill -STOP $$; echo on; while read line; do echo got:$line; done`},
		Dir: "/", Env: os.Environ(), PTY: size,
	})
	readUntil(t, p, "ready")
	readUntil(t, p, "on")
	_, _ = p.Write([]byte("more\n"))
	readUntil(t, p, "got:more")
	_ = p.Close()
	_, _ = io.ReadAll(p)
	if exit := p.Exit(); exit == nil || exit.Code != 3 || exit.Signal != "" {
		t.Errorf("exit: %+v", exit)
	}

	shell := c.Start(Spec{Path: "/bin/sh", Args: []string{"-i"}, Dir: "/", Env: append(os.Environ(), "PS1=ready$ ", "ENV="), PTY: size})
	readUntil(t, shell, "ready$ ")
	_, _ = shell.Write([]byte("sleep 100\n"))
	group := 0
	for deadline := time.Now().Add(5 * time.Second); group == 0; time.Sleep(10 * time.Millisecond) {
		if group = shell.Foreground(); time.Now().After(deadline) {
			t.Fatal("no job in the foreground")
		}
	}
	time.Sleep(200 * time.Millisecond)
	_, _ = shell.Write([]byte{0x1a})
	readUntil(t, shell, "ready$ ")
	_ = shell.Close()
	_, _ = io.ReadAll(shell)
	for range 100 {
		if syscall.Kill(-group, 0) == syscall.ESRCH {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	_ = syscall.Kill(-group, syscall.SIGKILL)
	t.Error("the stopped job is left")
}
