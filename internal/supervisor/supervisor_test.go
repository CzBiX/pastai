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
