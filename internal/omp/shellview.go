package omp

import (
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"sync"
	"time"

	"pastai/internal/protocol"
)

const (
	// maxScript bounds the commands that are presented; drawing takes longer than reading them.
	maxScript        = 256 * 1024
	shellViewTimeout = 10 * time.Second
	shellViewIdle    = time.Minute
	// shellViewRetry is how long the engine is left alone after it did not start.
	shellViewRetry = time.Minute
)

//go:embed shellview.js
var shellViewScript string

// ShellRun is what a bash result says about how its command ran.
type ShellRun struct {
	// Trace is omp's ShellTrace without its replay history; nil when there is none.
	Trace json.RawMessage
	// Cwd is where the command ran when the call said so; a leading cd is then
	// not part of the traced script.
	Cwd string
}

// ParseShellRun reads the details of a bash result or of its progress.
func ParseShellRun(details json.RawMessage) ShellRun {
	var raw struct {
		Trace map[string]json.RawMessage `json:"trace"`
		Cwd   string                     `json:"cwd"`
	}
	_ = json.Unmarshal(details, &raw)
	run := ShellRun{Cwd: raw.Cwd}
	if raw.Trace != nil {
		delete(raw.Trace, "history")
		run.Trace, _ = json.Marshal(raw.Trace)
	}
	return run
}

// ShellEngine presents shell commands as omp's own cards do. The parser is part
// of omp's native addon and has no command line, so a small script (shellview.js)
// calls it. It runs in the Bun that omp is built on, starts when needed and
// stops when idle; it opens no session.
type ShellEngine struct {
	omp string
	env []string

	mu      sync.Mutex
	closed  bool
	cmd     *exec.Cmd
	in      io.WriteCloser
	out     *json.Decoder
	idle    *time.Timer
	retryAt time.Time
}

func NewShellEngine(omp string, env []string) *ShellEngine {
	return &ShellEngine{omp: omp, env: env}
}

// Present draws a script, or the run it had when trace is set. live: it still runs.
func (e *ShellEngine) Present(script string, trace json.RawMessage, live bool) (rows []protocol.ShellRow, omitted int, err error) {
	if len(script) > maxScript {
		return nil, 0, errors.New("the command is too long to present")
	}
	request, err := json.Marshal(struct {
		Script string          `json:"script"`
		Trace  json.RawMessage `json:"trace,omitempty"`
		Live   bool            `json:"live"`
	}{script, trace, live})
	if err != nil {
		return nil, 0, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.start(); err != nil {
		return nil, 0, err
	}
	var answer struct {
		Rows    []protocol.ShellRow `json:"rows"`
		Omitted int                 `json:"omitted"`
		Error   string              `json:"error"`
	}
	process := e.cmd.Process
	timeout := time.AfterFunc(shellViewTimeout, func() { _ = process.Kill() })
	_, err = e.in.Write(append(request, '\n'))
	if err == nil {
		err = e.out.Decode(&answer)
	}
	timeout.Stop()
	if err != nil {
		e.stop()
		e.retryAt = time.Now().Add(shellViewRetry)
		return nil, 0, err
	}
	e.idle.Reset(shellViewIdle)
	if answer.Error != "" {
		return nil, 0, errors.New(answer.Error)
	}
	return answer.Rows, answer.Omitted, nil
}

func (e *ShellEngine) start() error {
	switch {
	case e.closed:
		return errors.New("the shell engine is closed")
	case e.cmd != nil:
		return nil
	case time.Now().Before(e.retryAt):
		return errors.New("the shell engine failed a moment ago")
	}
	script, err := isScript(e.omp)
	if err != nil {
		return err
	}
	var cmd *exec.Cmd
	if script {
		// Installed as a package: `#!/usr/bin/env bun`.
		cmd = exec.Command("/usr/bin/env", "bun", "-e", shellViewScript, e.omp)
		cmd.Env = e.env
	} else {
		cmd = exec.Command(e.omp, "-e", shellViewScript, e.omp)
		cmd.Env = append(e.env[:len(e.env):len(e.env)], "BUN_BE_BUN=1")
	}
	// Bun reads .env and bunfig.toml of its directory.
	cmd.Dir = "/"
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	e.cmd, e.in, e.out = cmd, in, json.NewDecoder(out)
	e.idle = time.AfterFunc(shellViewIdle, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		// A later process has its own timer.
		if e.cmd == cmd {
			e.stop()
		}
	})
	return nil
}

func (e *ShellEngine) stop() {
	if e.cmd == nil {
		return
	}
	e.idle.Stop()
	_ = e.cmd.Process.Kill()
	_ = e.cmd.Wait()
	e.cmd, e.in, e.out = nil, nil, nil
}

func (e *ShellEngine) Close() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.closed = true
	e.stop()
}

func isScript(path string) (bool, error) {
	file, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer file.Close()
	var magic [2]byte
	_, err = io.ReadFull(file, magic[:])
	return string(magic[:]) == "#!", err
}
