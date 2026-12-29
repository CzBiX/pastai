package hub

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"pastai/internal/omp"
	"pastai/internal/protocol"
)

func TestServiceList(t *testing.T) {
	root := t.TempDir()
	dir, link := filepath.Join(root, "dir"), filepath.Join(root, "link")
	if err := errors.Join(os.Mkdir(dir, 0o700), os.Symlink(dir, link)); err != nil {
		t.Fatal(err)
	}
	dir = canonical(dir)
	var units []omp.Unit
	if err := json.Unmarshal([]byte(strings.ReplaceAll(`[
		{"id":"global","kind":"proc","scope":{"kind":"global"},"key":"g","state":"running","startedAt":9000000},
		{"id":"session","kind":"proc","scope":{"kind":"session","id":"s"},"key":"s","state":"running","startedAt":9000000},
		{"id":"other","kind":"proc","scope":{"kind":"project","dir":"/other"},"key":"o","state":"running","startedAt":9000000},
		{"id":"headless","kind":"proc","scope":DIR,"key":"omp.browser.headless","state":"running","startedAt":9000000},
		{"id":"headed","kind":"proc","scope":DIR,"key":"omp.browser.headed","state":"exited","startedAt":9000000,"exitedAt":9000001},
		{"id":"external","kind":"external","scope":DIR,"key":"python","state":"running","startedAt":9000000},
		{"id":"old","kind":"proc","scope":DIR,"key":"old","state":"failed","startedAt":1,"exitedAt":6399999},
		{"id":"lost","kind":"proc","scope":DIR,"key":"lost","state":"exited","startedAt":1},
		{"id":"ended","kind":"proc","scope":DIR,"key":"ended","state":"failed","startedAt":9500000,"exitedAt":9500001,"exitCode":3,"restartCount":2},
		{"id":"kept","kind":"proc","scope":DIR,"key":"kept","state":"exited","startedAt":1,"exitedAt":6400000,"exitCode":143,"exitReason":"stopped"},
		{"id":"long","kind":"proc","scope":DIR,"key":"web","state":"ready","owner":"o","startedAt":1,
			"command":"/bin/omp __omp_worker_shell_process --source /x/shell.sh -- npm run dev -- --port 1"},
		{"id":"foreign","kind":"proc","scope":DIR,"key":"foreign","state":"running","owner":"p","startedAt":8000000},
		{"id":"foreign-ended","kind":"proc","scope":DIR,"key":"foreign-ended","state":"exited","owner":"p","startedAt":9500000,"exitedAt":9500001},
		{"id":"new","kind":"proc","scope":DIR,"key":"new","state":"starting","startedAt":9000000,"command":"adb -- logcat"}]`,
		"DIR", fmt.Sprintf(`{"kind":"project","dir":%q}`, dir))), &units); err != nil {
		t.Fatal(err)
	}
	v := newServices(defaultServiceTimes)
	v.setUnits(units)
	want := []protocol.Service{
		{ID: "new", Name: "new", Status: "starting", Command: "adb -- logcat", StartedAt: 9000000},
		{ID: "foreign", Name: "foreign", Status: "running", Owner: "p", Other: true, StartedAt: 8000000},
		{ID: "long", Name: "web", Status: "ready", Command: "npm run dev -- --port 1", Owner: "o", StartedAt: 1},
		{ID: "ended", Name: "ended", Status: "failed", StartedAt: 9500000, EndedAt: 9500001, ExitCode: 3, Restarts: 2},
		{ID: "kept", Name: "kept", Status: "exited", StartedAt: 1, EndedAt: 6400000},
	}
	own := func(owner string) bool { return owner == "o" }
	for _, path := range []string{dir, link} {
		if list, _ := v.list(path, time.UnixMilli(10_000_000), own); !reflect.DeepEqual(list, want) {
			t.Errorf("services of %s: %+v", path, list)
		}
	}
	if list, _ := v.list(root, time.UnixMilli(10_000_000), own); len(list) != 0 {
		t.Errorf("services of the parent directory: %+v", list)
	}
}

func TestServiceLog(t *testing.T) {
	if got := serviceLog("one\n[web: running]\n"); got != "one\n[web: running]\n" {
		t.Errorf("short output: %q", got)
	}
	// The limit falls into the middle of a character.
	got := serviceLog(strings.Repeat("€", serviceLogBytes) + "\n")
	if len(got) > serviceLogBytes || len(got) < serviceLogBytes-3 || !utf8.ValidString(got) {
		t.Errorf("%d bytes, valid: %v", len(got), utf8.ValidString(got))
	}
}

// daemon is a stand-in for omp's daemon.
type daemon struct {
	t       *testing.T
	dir     string
	version int

	mu       sync.Mutex
	listener net.Listener
	conns    map[net.Conn]bool
	units    map[string]omp.Unit
	// requests are the operations it got; those of logs and cancel it leaves to the test.
	requests chan request
	// open counts connections as they come and go.
	open chan int
}

type request struct {
	conn net.Conn

	ID         string `json:"id"`
	Op         string `json:"op"`
	Unit       string `json:"unit"`
	Generation string `json:"generation"`
	RequestID  string `json:"requestId"`
	Cursor     *int64 `json:"cursor"`
	Follow     bool   `json:"follow"`
}

func (r request) answer(result string) {
	fmt.Fprintf(r.conn, `{"id":%q,"ok":true,"result":%s}`+"\n", r.ID, result)
}

func newDaemon(t *testing.T) *daemon {
	dir, err := os.MkdirTemp("/tmp", "pastai-hub")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	d := &daemon{
		t: t, dir: dir, version: 1, conns: map[net.Conn]bool{}, units: map[string]omp.Unit{},
		requests: make(chan request, 100), open: make(chan int, 1000),
	}
	t.Cleanup(d.stop)
	return d
}

func (d *daemon) start() {
	d.t.Helper()
	if err := os.WriteFile(filepath.Join(d.dir, "token"), []byte("secret"), 0o600); err != nil {
		d.t.Fatal(err)
	}
	listener, err := net.Listen("unix", filepath.Join(d.dir, "daemon.sock"))
	if err != nil {
		d.t.Fatal(err)
	}
	d.mu.Lock()
	d.listener = listener
	d.mu.Unlock()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			d.mu.Lock()
			d.conns[conn] = true
			d.open <- len(d.conns)
			d.mu.Unlock()
			go d.serve(conn)
		}
	}()
}

func (d *daemon) stop() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.listener != nil {
		d.listener.Close()
		d.listener = nil
	}
	for conn := range d.conns {
		conn.Close()
	}
}

func (d *daemon) serve(conn net.Conn) {
	defer func() {
		conn.Close()
		d.mu.Lock()
		delete(d.conns, conn)
		d.open <- len(d.conns)
		d.mu.Unlock()
	}()
	lines := bufio.NewScanner(conn)
	if !lines.Scan() {
		return
	}
	fmt.Fprintf(conn, `{"v":%d,"daemon":{"pid":1,"build":"x","startedAt":1},"caps":{}}`+"\n", d.version)
	for lines.Scan() {
		r := request{conn: conn}
		if err := json.Unmarshal(lines.Bytes(), &r); err != nil {
			d.t.Errorf("request %s: %v", lines.Bytes(), err)
			return
		}
		d.mu.Lock()
		switch r.Op {
		case "watch":
			r.answer("{}")
		case "list":
			units, _ := json.Marshal(slices.Collect(maps.Values(d.units)))
			r.answer(`{"units":` + string(units) + `}`)
		case "stop":
			unit, _ := json.Marshal(d.units[r.Unit])
			r.answer(`{"unit":` + string(unit) + `}`)
		}
		d.mu.Unlock()
		d.requests <- r
	}
}

// set changes a unit and tells who watches.
func (d *daemon) set(unit omp.Unit, removed bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.units[unit.ID] = unit
	if removed {
		delete(d.units, unit.ID)
	}
	data, _ := json.Marshal(unit)
	for conn := range d.conns {
		fmt.Fprintf(conn, `{"ev":"unit","unit":%s,"removed":%v}`+"\n", data, removed)
	}
}

func (d *daemon) next(op string) request {
	d.t.Helper()
	for {
		if r := receive(d.t, "a request "+op, d.requests); r.Op == op {
			return r
		}
	}
}

func (d *daemon) connections(want int) {
	d.t.Helper()
	for receive(d.t, fmt.Sprint(want, " connections"), d.open) != want {
	}
}

func receive[T any](t *testing.T, what string, from <-chan T) T {
	t.Helper()
	select {
	case v := <-from:
		return v
	case <-time.After(10 * time.Second):
		t.Fatalf("waiting for %s", what)
		panic("unreachable")
	}
}

// watcher is a client.
type watcher chan protocol.SessionEvent

func (w watcher) Send(_ string, data json.RawMessage) {
	var ev protocol.SessionEvent
	_ = json.Unmarshal(data, &ev)
	if ev.Type == protocol.SessionEventTypeServices {
		w <- ev
	}
}

// state is the event in short.
func (w watcher) state(t *testing.T) string {
	t.Helper()
	ev := receive(t, "services", w)
	var parts []string
	for _, service := range ev.Services {
		parts = append(parts, service.Name+" "+string(service.Status))
	}
	if ev.ServicesError != "" {
		parts = append(parts, ev.ServicesError)
	}
	return strings.Join(parts, ",")
}

func (w watcher) want(t *testing.T, want string) {
	t.Helper()
	if got := w.state(t); got != want {
		t.Fatalf("services %q, want %q", got, want)
	}
}

func (w watcher) quiet(t *testing.T) {
	t.Helper()
	select {
	case ev := <-w:
		t.Errorf("unexpected event: %+v", ev)
	default:
	}
}

var testServiceTimes = serviceTimes{
	leave: 20 * time.Millisecond, grace: time.Hour, retryMin: time.Millisecond, retryMax: 5 * time.Millisecond,
	refused: 10 * time.Millisecond, expire: time.Hour,
}

// serviceHub is a hub with nothing but services, those of d.
func serviceHub(t *testing.T, d *daemon, times serviceTimes) (*Hub, *bytes.Buffer) {
	ctx, cancel := context.WithCancel(context.Background())
	log := &bytes.Buffer{}
	h := &Hub{
		cfg: Config{Env: []string{"OMP_DAEMON_DIR=" + d.dir}, Log: slog.New(slog.NewTextHandler(log, nil))},
		ctx: ctx, cancel: cancel, services: newServices(times), sessions: map[string]*Session{},
	}
	go h.followServices()
	t.Cleanup(func() {
		cancel()
		<-h.services.done
	})
	return h, log
}

// view opens a session in dir.
func view(t *testing.T, h *Hub, id, dir string) (*Session, watcher, *protocol.Snapshot) {
	t.Helper()
	s := h.adopt(id, "", dir)
	s.mu.Lock()
	// So that no omp process is started.
	s.booting = true
	s.mu.Unlock()
	w := make(watcher, 100)
	var snap *protocol.Snapshot
	if err := s.Subscribe(w, nil, func(result protocol.SubscribeResult) { snap = result.Snapshot }); err != nil {
		t.Fatal(err)
	}
	return s, w, snap
}

func unit(id, dir, state, generation string) omp.Unit {
	u := omp.Unit{ID: id, Kind: "proc", Key: id, State: state, Generation: generation, StartedAt: time.Now().UnixMilli()}
	u.Scope.Kind, u.Scope.Dir = "project", canonical(dir)
	return u
}

func TestServicesFollowDaemon(t *testing.T) {
	d := newDaemon(t)
	h, log := serviceHub(t, d, testServiceTimes)
	dir, other := t.TempDir(), t.TempDir()
	d.units["web"] = unit("web", dir, "running", "1")

	// omp's daemon starts while somebody watches.
	s, w, snap := view(t, h, "one", dir)
	_, elsewhere, _ := view(t, h, "two", other)
	if len(snap.Services) != 0 || snap.ServicesError != "" {
		t.Errorf("first snapshot: %+v", snap)
	}
	d.start()
	w.want(t, "web running")
	d.next("watch")
	d.next("list")

	changed := unit("web", dir, "ready", "1")
	d.set(changed, false)
	w.want(t, "web ready")
	// Nothing that shows.
	d.set(changed, false)
	d.set(omp.Unit{ID: "module", Kind: "lsp", State: "running"}, false)
	d.set(unit("api", other, "running", "1"), false)
	elsewhere.want(t, "api running")
	d.set(changed, true)
	w.want(t, "")
	w.quiet(t)

	// The daemon goes away and comes back with other units; the old list stays meanwhile.
	d.set(changed, false)
	w.want(t, "web ready")
	d.stop()
	d.connections(0)
	d.mu.Lock()
	d.units["web"] = unit("web", dir, "failed", "2")
	d.mu.Unlock()
	d.start()
	w.want(t, "web failed")
	elsewhere.quiet(t)

	// Nobody watches: the connection ends. The conversation of a subagent shows no services.
	view(t, h, "one/Agent", dir)
	s.Unsubscribe(w)
	h.forget("two")
	d.connections(0)

	d.mu.Lock()
	d.units["web"] = unit("web", dir, "starting", "3")
	d.mu.Unlock()
	_, w, _ = view(t, h, "one", dir)
	w.want(t, "web starting")
	h.cancel()
	<-h.services.done
	d.connections(0)
	if log.Len() > 0 {
		t.Errorf("logged: %s", log)
	}
}

func TestServicesWithoutDaemon(t *testing.T) {
	d := newDaemon(t)
	times := testServiceTimes
	times.grace = 30 * time.Millisecond
	h, _ := serviceHub(t, d, times)
	dir := t.TempDir()
	s, w, _ := view(t, h, "one", dir)
	for _, err := range []error{s.StopService(t.Context(), "web"), func() error {
		_, err := s.ServiceLogs(t.Context(), "web", nil)
		return err
	}()} {
		if failure := new(protocol.Error); !errors.As(err, &failure) || failure.Message != "omp's background services are not running" {
			t.Errorf("without a daemon: %v", err)
		}
	}
	d.units["web"] = unit("web", dir, "running", "1")
	d.start()
	w.want(t, "web running")
	d.stop()
	w.want(t, "")
}

func TestServicesOfUnsupportedDaemon(t *testing.T) {
	d := newDaemon(t)
	d.version = 2
	h, log := serviceHub(t, d, testServiceTimes)
	dir := t.TempDir()
	d.units["web"] = unit("web", dir, "running", "1")
	d.start()
	s, w, _ := view(t, h, "one", dir)
	const message = "Can't read services: this version of omp is not supported"
	w.want(t, message)
	// It is tried again, but reported once.
	for range 3 {
		d.connections(1)
	}
	w.quiet(t)
	if err := s.StopService(t.Context(), "web"); err == nil || !strings.Contains(err.Error(), message) {
		t.Errorf("stop: %v", err)
	}
	if _, _, snap := view(t, h, "two", dir); snap.ServicesError != message {
		t.Errorf("snapshot: %q", snap.ServicesError)
	}
	d.stop()
	d.connections(0)
	d.version = 1
	d.start()
	for {
		if state := w.state(t); state == "web running" {
			break
		} else if state != "" {
			t.Fatalf("services %q", state)
		}
	}
	h.cancel()
	<-h.services.done
	if n := strings.Count(log.String(), "another protocol version"); n != 1 {
		t.Errorf("logged %d times: %s", n, log)
	}
}

func TestServicesExpire(t *testing.T) {
	d := newDaemon(t)
	times := testServiceTimes
	times.expire = 10 * time.Millisecond
	h, _ := serviceHub(t, d, times)
	dir := t.TempDir()
	ended := unit("web", dir, "exited", "1")
	ended.ExitedAt = time.Now().Add(200*time.Millisecond - serviceKept).UnixMilli()
	d.units["web"] = ended
	d.start()
	_, w, _ := view(t, h, "one", dir)
	w.want(t, "web exited")
	w.want(t, "")
}

func TestServiceCalls(t *testing.T) {
	d := newDaemon(t)
	h, _ := serviceHub(t, d, testServiceTimes)
	dir, other := t.TempDir(), t.TempDir()
	d.units["web"] = unit("web", dir, "running", "1")
	d.units["api"] = unit("api", other, "running", "1")
	d.start()
	s, w, _ := view(t, h, "one", dir)
	w.want(t, "web running")
	type result struct {
		protocol.ServiceLogsResult
		err error
	}
	logs := func(ctx context.Context, cursor *int64) chan result {
		done := make(chan result, 1)
		go func() {
			logs, err := s.ServiceLogs(ctx, "web", cursor)
			done <- result{logs, err}
		}()
		return done
	}

	plain := logs(t.Context(), nil)
	if r := d.next("logs"); r.Follow || r.Cursor != nil {
		t.Errorf("request: %+v", r)
	} else {
		r.answer(`{"text":"plain","terminalOutput":"","cursor":500}`)
	}
	if got := receive(t, "logs", plain); got.err != nil || got.Text != "plain" || got.Cursor != 500 {
		t.Errorf("logs: %+v", got)
	}

	// The client leaves.
	ctx, cancel := context.WithCancel(t.Context())
	left := logs(ctx, new(int64(500)))
	follow := d.next("logs")
	if !follow.Follow || *follow.Cursor != 500 {
		t.Errorf("request with a cursor: %+v", follow)
	}
	cancel()
	receive(t, "the end of the call", left)
	if r := d.next("cancel"); r.RequestID != follow.ID {
		t.Errorf("cancelled %+v, not %+v", r, follow)
	}

	// The service is started again, and has written less than before.
	waiting := logs(t.Context(), new(int64(500)))
	d.next("logs")
	d.set(unit("web", dir, "running", "2"), false)
	if r := d.next("logs"); r.Follow {
		t.Errorf("request after a restart: %+v", r)
	} else {
		r.answer(`{"text":"plain","terminalOutput":"styled","cursor":3}`)
	}
	if got := receive(t, "logs", waiting); got.err != nil || got.Text != "styled" || got.Cursor != 3 {
		t.Errorf("logs after a restart: %+v", got)
	}

	code := func(err error) protocol.ErrorCode {
		failure := new(protocol.Error)
		errors.As(err, &failure)
		return failure.Code
	}
	for _, id := range []string{"api", "unknown"} {
		if err := s.StopService(t.Context(), id); code(err) != protocol.ErrorCodeNotFound {
			t.Errorf("stop %s: %v", id, err)
		}
	}
	// Started again, which is not known here yet.
	d.mu.Lock()
	d.units["web"] = unit("web", dir, "running", "3")
	d.mu.Unlock()
	if err := s.StopService(t.Context(), "web"); err == nil || !strings.Contains(err.Error(), "restarted") {
		t.Errorf("stop a service that was restarted: %v", err)
	}
	if r := d.next("stop"); r.Generation != "2" {
		t.Errorf("stop: %+v", r)
	}
	d.set(unit("web", dir, "exited", "3"), false)
	for w.state(t) != "web exited" {
	}
	if err := s.StopService(t.Context(), "web"); code(err) != protocol.ErrorCodeBadRequest {
		t.Errorf("stop an ended service: %v", err)
	}
}
