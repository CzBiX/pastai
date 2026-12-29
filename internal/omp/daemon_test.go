package omp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestResolveDaemon(t *testing.T) {
	home, state, empty := t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.Mkdir(filepath.Join(state, "omp"), 0o700); err != nil {
		t.Fatal(err)
	}
	long := "/tmp/" + strings.Repeat("a", 95)
	unix := func(dir string) DaemonAddress {
		return DaemonAddress{"unix", ipcEndpoint(dir, "daemon"), filepath.Join(dir, "token")}
	}
	for name, test := range map[string]struct {
		env  []string
		want DaemonAddress
	}{
		"default":        {nil, unix(home + "/.omp/run/daemon")},
		"config dir":     {[]string{"PI_CONFIG_DIR=.other", "OMP_PROFILE=work", "PI_CODING_AGENT_DIR=/x"}, unix(home + "/.other/run/daemon")},
		"XDG":            {[]string{"XDG_STATE_HOME=" + state}, unix(state + "/omp/run/daemon")},
		"XDG without it": {[]string{"XDG_STATE_HOME=" + empty}, unix(home + "/.omp/run/daemon")},
		"own dir":        {[]string{"XDG_STATE_HOME=" + state, "OMP_DAEMON_DIR=/tmp/x/../d/"}, DaemonAddress{"unix", "/tmp/d/daemon.sock", "/tmp/d/token"}},
		// As omp's native addon names it.
		"long dir": {[]string{"OMP_DAEMON_DIR=" + long}, DaemonAddress{"unix", fmt.Sprintf("/tmp/omp-%d/f140bc1063d839df.sock", os.Geteuid()), long + "/token"}},
		"TCP":      {[]string{"OMP_DAEMON_DIR=/tmp/d", "OMP_DAEMON_TCP= [::1]:80 "}, DaemonAddress{"tcp", "[::1]:80", "/tmp/d/token"}},
	} {
		if got, err := ResolveDaemon(Getenv(test.env), home); err != nil || got != test.want {
			t.Errorf("%s: %+v, %v, want %+v", name, got, err, test.want)
		}
	}
	for _, tcp := range []string{"80", "host:port", "host:70000"} {
		if _, err := ResolveDaemon(Getenv([]string{"OMP_DAEMON_TCP=" + tcp}), home); err == nil {
			t.Errorf("%s was accepted", tcp)
		}
	}
}

// peer is the daemon's side of one connection.
type peer struct {
	t    *testing.T
	conn net.Conn
	in   *bufio.Scanner
}

func (p *peer) read() map[string]any {
	p.t.Helper()
	_ = p.conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	if !p.in.Scan() {
		p.t.Fatalf("no request: %v", p.in.Err())
	}
	var line map[string]any
	if err := json.Unmarshal(p.in.Bytes(), &line); err != nil {
		p.t.Fatal(err)
	}
	return line
}

func (p *peer) send(format string, args ...any) {
	p.t.Helper()
	if _, err := fmt.Fprintf(p.conn, format+"\n", args...); err != nil {
		p.t.Fatal(err)
	}
}

// dialPeer dials a daemon that answers the hello with welcome.
func dialPeer(t *testing.T, welcome string) (*Daemon, *peer, error) {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "pastai-daemon")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	addr, err := ResolveDaemon(Getenv([]string{"OMP_DAEMON_DIR=" + dir}), "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DialDaemon(t.Context(), addr); !errors.Is(err, ErrNoDaemon) {
		t.Errorf("without a token: %v", err)
	}
	if err := os.WriteFile(addr.token, []byte("secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := DialDaemon(t.Context(), addr); !errors.Is(err, ErrNoDaemon) {
		t.Errorf("without a socket: %v", err)
	}
	listener, err := net.Listen("unix", addr.address)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	accepted := make(chan *peer, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		p := &peer{t, conn, bufio.NewScanner(conn)}
		p.in.Scan()
		fmt.Fprintln(conn, welcome)
		accepted <- p
	}()
	d, err := DialDaemon(t.Context(), addr)
	p := <-accepted
	t.Cleanup(func() { p.conn.Close() })
	if hello := p.in.Text(); !strings.Contains(hello, `"v":1,"token":"secret"`) || !strings.Contains(hello, `"exe":[]`) {
		t.Errorf("hello: %s", hello)
	}
	if err == nil {
		t.Cleanup(d.Close)
	}
	return d, p, err
}

const welcome = `{"v":1,"daemon":{"pid":1,"build":"1","startedAt":1},"caps":{}}`

func TestDaemonRefusals(t *testing.T) {
	refused := new(DaemonError)
	for answer, ok := range map[string]func(error) bool{
		`{"v":2,"daemon":{},"caps":{}}`:                                  func(err error) bool { return errors.Is(err, ErrDaemonVersion) },
		`{"error":"Daemon protocol 2 does not match client protocol 1"}`: func(err error) bool { return errors.Is(err, ErrDaemonVersion) },
		`{"error":"Daemon authentication failed"}`:                       func(err error) bool { return errors.As(err, &refused) },
		`{"error":"Daemon is shutting down"}`:                            func(err error) bool { return errors.Is(err, errDaemonLeaving) },
	} {
		if _, _, err := dialPeer(t, answer); !ok(err) {
			t.Errorf("%s: %v", answer, err)
		}
	}
}

func TestDaemonWatch(t *testing.T) {
	d, p, err := dialPeer(t, welcome)
	if err != nil {
		t.Fatal(err)
	}
	seen := make(chan string, 10)
	watching := make(chan error, 1)
	go func() {
		watching <- d.Watch(t.Context(), func(units []Unit) {
			for _, unit := range units {
				seen <- "list " + unit.ID + " " + unit.State
			}
		}, func(unit Unit, removed bool) { seen <- fmt.Sprint("event ", unit.ID, " ", unit.State, " ", removed) })
	}()
	request := p.read()
	if request["op"] != "watch" {
		t.Fatalf("first request: %v", request)
	}
	p.send(`{"id":%q,"ok":true,"result":{}}`, request["id"])
	// Older than the list.
	p.send(`{"ev":"unit","unit":{"id":"a","state":"starting"}}`)
	if request = p.read(); request["op"] != "list" {
		t.Fatalf("second request: %v", request)
	}
	// In one write, so that an event is at hand while the list is handled. The
	// line is longer than the buffer of a Scanner by default.
	p.send(`{"id":%q,"ok":true,"result":{"units":[{"id":"a","state":"running","command":%q}]}}`+"\n"+
		`{"ev":"later","unit":1}`+"\n"+
		`{"ev":"unit","unit":{"id":"a","state":"exited"},"removed":true}`, request["id"], strings.Repeat("x", 100_000))
	for _, want := range []string{"list a running", "event a exited true"} {
		if got := <-seen; got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
	if err := <-watching; err != nil {
		t.Error(err)
	}
	p.conn.Close()
	<-d.Ended()
	if _, err := d.Stop(t.Context(), "a", "1"); !errors.Is(err, ErrDaemonGone) {
		t.Errorf("a call after the end: %v", err)
	}
}

func TestDaemonLogs(t *testing.T) {
	d, p, err := dialPeer(t, welcome)
	if err != nil {
		t.Fatal(err)
	}
	type result struct {
		logs UnitLogs
		err  error
	}
	read := func(ctx context.Context, cursor *int64) chan result {
		done := make(chan result, 1)
		go func() {
			logs, err := d.Logs(ctx, "a", 200, cursor, time.Minute)
			done <- result{logs, err}
		}()
		return done
	}
	ctx, cancel := context.WithCancel(t.Context())
	waiting := read(ctx, new(int64(0)))
	follow := p.read()
	id := follow["id"]
	delete(follow, "id")
	if want := map[string]any{"op": "logs", "unit": "a", "lines": 200.0, "head": false, "follow": true, "cursor": 0.0, "timeoutMs": 60000.0}; !reflect.DeepEqual(follow, want) {
		t.Errorf("request: %v", follow)
	}
	// Another request is not held up.
	plain := read(t.Context(), nil)
	request := p.read()
	if request["follow"] != false || request["cursor"] != nil {
		t.Errorf("request without a cursor: %v", request)
	}
	p.send(`{"id":%q,"ok":true,"result":{"text":"plain","terminalOutput":"styled","cursor":7}}`, request["id"])
	if got := <-plain; got.err != nil || got.logs != (UnitLogs{"plain", "styled", 7}) {
		t.Errorf("logs: %+v", got)
	}

	cancel()
	if got := <-waiting; !errors.Is(got.err, context.Canceled) {
		t.Errorf("cancelled: %+v", got)
	}
	if request := p.read(); request["op"] != "cancel" || request["requestId"] != id {
		t.Errorf("after the end of a call: %v", request)
	}
	p.send(`{"id":%q,"ok":false,"error":"cancelled"}`, id)

	failing := read(t.Context(), nil)
	p.send(`{"id":%q,"ok":false,"error":"Unknown unit a"}`, p.read()["id"])
	if got := <-failing; got.err == nil || got.err.Error() != "Unknown unit a" {
		t.Errorf("failed: %+v", got)
	}

	lost := read(t.Context(), new(int64(7)))
	p.read()
	p.conn.Close()
	if got := <-lost; !errors.Is(got.err, ErrDaemonGone) {
		t.Errorf("lost: %+v", got)
	}
}
