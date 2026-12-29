package omp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/cespare/xxhash/v2"
)

const (
	// daemonProtocol is the version of omp's internal protocol spoken here
	// (daemon/protocol.ts).
	daemonProtocol = 1

	daemonDialTimeout  = 2 * time.Second
	daemonHelloTimeout = 10 * time.Second
	daemonCallTimeout  = 10 * time.Second
	// daemonSlack is what a call may take beyond the time omp's daemon waits.
	daemonSlack = 5 * time.Second
	// daemonStopTime is how long a service may take to end before it is killed, as
	// with omp ps stop.
	daemonStopTime = 5 * time.Second
	// daemonLineLimit is that of omp's own client.
	daemonLineLimit = 64 << 20
)

var (
	// ErrNoDaemon means that omp's daemon is not running.
	ErrNoDaemon = errors.New("omp's daemon is not running")
	// ErrDaemonVersion means that omp's daemon speaks another protocol.
	ErrDaemonVersion = errors.New("omp's daemon speaks another protocol version")
	// ErrDaemonTimeout means that a call got no answer; it may still be carried out.
	ErrDaemonTimeout = errors.New("omp's daemon did not answer in time")
	// ErrDaemonGone means that the connection ended.
	ErrDaemonGone = errors.New("the connection to omp's daemon ended")
	// errDaemonLeaving means that the daemon is about to exit or to restart.
	errDaemonLeaving = errors.New("omp's daemon is going away")
)

// DaemonError is a refusal by omp's daemon.
type DaemonError struct{ Message string }

func (e *DaemonError) Error() string { return e.Message }

// daemonError tells a refusal for good from that of a daemon which is replaced.
func daemonError(message string) error {
	if message == "Daemon is shutting down" || message == "Daemon is restarting" {
		return errDaemonLeaving
	}
	return &DaemonError{Message: message}
}

// DaemonAddress is where omp's daemon, one for all projects of a user, listens.
type DaemonAddress struct {
	network, address string
	// token is the file with the secret of the hello.
	token string
}

// ResolveDaemon finds the daemon as omp does (daemon/paths.ts): from
// OMP_DAEMON_DIR, OMP_DAEMON_TCP, PI_CONFIG_DIR and, once its omp directory
// exists, XDG_STATE_HOME. Profiles share the daemon.
func ResolveDaemon(getenv func(string) string, home string) (DaemonAddress, error) {
	dir := getenv("OMP_DAEMON_DIR")
	if dir == "" {
		root := configRoot(getenv, home)
		if xdg := getenv("XDG_STATE_HOME"); xdg != "" {
			if _, err := os.Stat(filepath.Join(xdg, "omp")); err == nil {
				root = filepath.Join(xdg, "omp")
			}
		}
		dir = filepath.Join(root, "run", "daemon")
	}
	dir, err := filepath.Abs(dir)
	if err != nil {
		return DaemonAddress{}, err
	}
	addr := DaemonAddress{network: "unix", address: ipcEndpoint(dir, "daemon"), token: filepath.Join(dir, "token")}
	if tcp := strings.TrimSpace(getenv("OMP_DAEMON_TCP")); tcp != "" {
		colon := strings.LastIndexByte(tcp, ':')
		if colon <= 0 {
			return DaemonAddress{}, fmt.Errorf("OMP_DAEMON_TCP must be host:port, got %s", tcp)
		}
		host := tcp[:colon]
		if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
			host = host[1 : len(host)-1]
		}
		if _, err := strconv.ParseUint(tcp[colon+1:], 10, 16); err != nil {
			return DaemonAddress{}, fmt.Errorf("OMP_DAEMON_TCP has an invalid port: %s", tcp)
		}
		addr.network, addr.address = "tcp", net.JoinHostPort(host, tcp[colon+1:])
	}
	return addr, nil
}

// ipcEndpoint is the socket that omp's native addon chooses for a directory:
// one in /tmp when the path in the directory is too long for an address.
func ipcEndpoint(dir, name string) string {
	path := filepath.Join(dir, name+".sock")
	// An address ends with a zero byte.
	if len(path) < len(syscall.RawSockaddrUnix{}.Path) {
		return path
	}
	return fmt.Sprintf("/tmp/omp-%d/%016x.sock", os.Geteuid(), xxhash.Sum64String(dir+"\x00"+name))
}

// Unit is a process or module that omp's daemon supervises.
type Unit struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Scope struct {
		Kind string `json:"kind"`
		// Dir is a canonical path.
		Dir string `json:"dir"`
	} `json:"scope"`
	// Key is the name of a service.
	Key string `json:"key"`
	// Generation changes whenever the process is started again.
	Generation   string `json:"generation"`
	State        string `json:"state"`
	Owner        string `json:"owner"`
	Command      string `json:"command"`
	StartedAt    int64  `json:"startedAt"`
	ExitedAt     int64  `json:"exitedAt"`
	ExitCode     int    `json:"exitCode"`
	ExitReason   string `json:"exitReason"`
	RestartCount int    `json:"restartCount"`
}

// UnitLogs is the end of a unit's output.
type UnitLogs struct {
	// Text has no styles; Styled is empty unless the unit has a terminal.
	Text   string `json:"text"`
	Styled string `json:"terminalOutput"`
	// Cursor is how much the process has written. It starts again with the process.
	Cursor int64 `json:"cursor"`
}

// Daemon is a connection to omp's daemon, which does not exit while it is open.
type Daemon struct {
	conn net.Conn
	// ended is closed when nothing more is handled.
	ended chan struct{}
	// onUnit is used by read alone.
	onUnit func(unit Unit, removed bool)

	writing sync.Mutex

	mu     sync.Mutex
	nextID int64
	calls  map[string]*daemonCall
	closed bool
}

type daemonCall struct {
	// handle runs before anything that the daemon sent after the answer is handled.
	handle func(result json.RawMessage) error
	done   chan error
}

type daemonRequest struct {
	ID         string `json:"id"`
	Op         string `json:"op"`
	Unit       string `json:"unit,omitempty"`
	Generation string `json:"generation,omitempty"`
	RequestID  string `json:"requestId,omitempty"`
	*logsRequest
	TimeoutMs *int64 `json:"timeoutMs,omitempty"`
}

type logsRequest struct {
	Lines  int    `json:"lines"`
	Head   bool   `json:"head"`
	Follow bool   `json:"follow"`
	Cursor *int64 `json:"cursor,omitempty"`
}

// DialDaemon connects to omp's daemon; it never starts one. The caller closes
// the connection.
func DialDaemon(ctx context.Context, addr DaemonAddress) (*Daemon, error) {
	token, err := os.ReadFile(addr.token)
	secret := strings.TrimSpace(string(token))
	if errors.Is(err, fs.ErrNotExist) || err == nil && secret == "" {
		return nil, ErrNoDaemon
	}
	if err != nil {
		return nil, err
	}
	dialer := net.Dialer{Timeout: daemonDialTimeout}
	conn, err := dialer.DialContext(ctx, addr.network, addr.address)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED) {
		return nil, ErrNoDaemon
	}
	if err != nil {
		return nil, err
	}
	lines := bufio.NewScanner(conn)
	lines.Buffer(nil, daemonLineLimit)
	if err := hello(ctx, conn, lines, secret); err != nil {
		conn.Close()
		return nil, err
	}
	d := &Daemon{conn: conn, ended: make(chan struct{}), calls: map[string]*daemonCall{}}
	go d.read(lines)
	return d, nil
}

func hello(ctx context.Context, conn net.Conn, lines *bufio.Scanner, token string) error {
	defer context.AfterFunc(ctx, func() { conn.Close() })()
	_ = conn.SetDeadline(time.Now().Add(daemonHelloTimeout))
	type client struct {
		PID   int      `json:"pid"`
		Build string   `json:"build"`
		Exe   []string `json:"exe"`
	}
	// Without an exe the daemon cannot be asked to become another build.
	data, _ := json.Marshal(struct {
		V      int    `json:"v"`
		Token  string `json:"token"`
		Client client `json:"client"`
	}{daemonProtocol, token, client{PID: os.Getpid(), Build: "pastai", Exe: []string{}}})
	_, err := conn.Write(append(data, '\n'))
	// A daemon on its way out may have answered already.
	if !lines.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if failure := net.Error(nil); errors.As(errors.Join(lines.Err(), err), &failure) && failure.Timeout() {
			return ErrDaemonTimeout
		}
		return ErrDaemonGone
	}
	var welcome struct {
		V     int    `json:"v"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(lines.Bytes(), &welcome); err != nil {
		return &DaemonError{Message: "Malformed daemon welcome"}
	}
	switch {
	case strings.HasPrefix(welcome.Error, "Daemon protocol "):
		return ErrDaemonVersion
	case welcome.Error != "":
		return daemonError(welcome.Error)
	case welcome.V != daemonProtocol:
		return ErrDaemonVersion
	}
	return conn.SetDeadline(time.Time{})
}

func (d *Daemon) read(lines *bufio.Scanner) {
	defer close(d.ended)
	defer d.end()
	for lines.Scan() {
		var line struct {
			ID     string          `json:"id"`
			OK     bool            `json:"ok"`
			Result json.RawMessage `json:"result"`
			Error  string          `json:"error"`

			Event   string          `json:"ev"`
			Unit    json.RawMessage `json:"unit"`
			Removed bool            `json:"removed"`
		}
		if json.Unmarshal(lines.Bytes(), &line) != nil {
			return
		}
		if line.Event != "" {
			if line.Event == "unit" && d.onUnit != nil {
				var unit Unit
				if json.Unmarshal(line.Unit, &unit) != nil {
					return
				}
				d.onUnit(unit, line.Removed)
			}
			continue
		}
		d.mu.Lock()
		call := d.calls[line.ID]
		delete(d.calls, line.ID)
		d.mu.Unlock()
		switch {
		case call == nil:
			// Given up, or the answer to a cancel.
		case line.OK:
			call.done <- call.handle(line.Result)
		default:
			call.done <- daemonError(line.Error)
		}
	}
}

// end closes the connection and fails the calls that wait.
func (d *Daemon) end() {
	d.conn.Close()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.closed = true
	for _, call := range d.calls {
		call.done <- ErrDaemonGone
	}
	clear(d.calls)
}

// Close ends the connection. No handler runs once it returned; handlers must
// not call it.
func (d *Daemon) Close() {
	d.conn.Close()
	<-d.ended
}

// Ended is closed when the connection has ended.
func (d *Daemon) Ended() <-chan struct{} { return d.ended }

func (d *Daemon) write(request daemonRequest) error {
	data, err := json.Marshal(request)
	if err != nil {
		return err
	}
	d.writing.Lock()
	defer d.writing.Unlock()
	_ = d.conn.SetWriteDeadline(time.Now().Add(daemonCallTimeout))
	if _, err := d.conn.Write(append(data, '\n')); err != nil {
		// Half a line may be out.
		d.conn.Close()
		return ErrDaemonGone
	}
	return nil
}

func (d *Daemon) call(ctx context.Context, request daemonRequest, timeout time.Duration, handle func(json.RawMessage) error) error {
	call := &daemonCall{handle: handle, done: make(chan error, 1)}
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return ErrDaemonGone
	}
	d.nextID++
	request.ID = strconv.FormatInt(d.nextID, 10)
	d.calls[request.ID] = call
	d.mu.Unlock()
	if err := d.write(request); err != nil {
		return err
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	var err error
	select {
	case err := <-call.done:
		return err
	case <-ctx.Done():
		err = ctx.Err()
	case <-timer.C:
		err = ErrDaemonTimeout
	}
	d.mu.Lock()
	_, waiting := d.calls[request.ID]
	delete(d.calls, request.ID)
	d.mu.Unlock()
	if !waiting {
		// Answered at the last moment: its handler runs or ran.
		return <-call.done
	}
	if request.Op == "logs" {
		_ = d.write(daemonRequest{ID: "cancel-" + request.ID, Op: "cancel", RequestID: request.ID})
	}
	return err
}

// Watch passes on all units, and from then on every unit that changes or is
// removed, in the order of the daemon. It is called once.
func (d *Daemon) Watch(ctx context.Context, list func([]Unit), changed func(unit Unit, removed bool)) error {
	// Watching first leaves no gap between the list and the changes.
	if err := d.call(ctx, daemonRequest{Op: "watch"}, daemonCallTimeout, func(json.RawMessage) error { return nil }); err != nil {
		return err
	}
	return d.call(ctx, daemonRequest{Op: "list"}, daemonCallTimeout, func(data json.RawMessage) error {
		var result struct {
			Units []Unit `json:"units"`
		}
		if err := json.Unmarshal(data, &result); err != nil {
			return &DaemonError{Message: "Malformed unit list: " + err.Error()}
		}
		list(result.Units)
		// Earlier changes are in the list.
		d.onUnit = changed
		return nil
	})
}

// Logs returns the last lines of a unit's output. With a cursor it waits until
// there is output beyond it, the unit ended, or wait passed.
func (d *Daemon) Logs(ctx context.Context, unit string, lines int, cursor *int64, wait time.Duration) (UnitLogs, error) {
	var logs UnitLogs
	timeout := daemonCallTimeout
	if cursor != nil {
		timeout = wait + daemonSlack
	}
	request := daemonRequest{
		Op: "logs", Unit: unit, TimeoutMs: new(wait.Milliseconds()),
		logsRequest: &logsRequest{Lines: lines, Follow: cursor != nil, Cursor: cursor},
	}
	err := d.call(ctx, request, timeout, func(data json.RawMessage) error { return json.Unmarshal(data, &logs) })
	return logs, err
}

// Stop ends a unit and returns it. A process started after generation is left
// running.
func (d *Daemon) Stop(ctx context.Context, unit, generation string) (Unit, error) {
	var result struct {
		Unit Unit `json:"unit"`
	}
	request := daemonRequest{Op: "stop", Unit: unit, Generation: generation, TimeoutMs: new(daemonStopTime.Milliseconds())}
	err := d.call(ctx, request, daemonStopTime+daemonSlack, func(data json.RawMessage) error { return json.Unmarshal(data, &result) })
	return result.Unit, err
}
