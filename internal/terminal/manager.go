// Package terminal runs programs in terminals that clients show and type into. The
// supervisor keeps them, and their latest output, while the daemon restarts.
package terminal

import (
	"cmp"
	"encoding/json"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/store"
	"pastai/internal/supervisor"
)

const (
	maxSide = 1000
	// publishDelay gathers changes of titles, which some programs animate.
	publishDelay = 100 * time.Millisecond
)

type Config struct {
	// Env is the environment of the user's login shell.
	Env []string
	// Processes runs the programs. Close the manager before it.
	Processes *supervisor.Client
	Log       *slog.Logger
}

// Subscriber receives events; Send must not block.
type Subscriber interface {
	Send(event string, data json.RawMessage)
}

type Manager struct {
	cfg Config
	env []string

	mu        sync.Mutex
	terminals map[string]*Terminal
	watchers  map[Subscriber]bool
	// due: publishSoon was called.
	due bool
}

// New takes over the terminals that outlived the last daemon.
func New(cfg Config) *Manager {
	m := &Manager{cfg: cfg, env: environment(cfg.Env), terminals: map[string]*Terminal{}, watchers: map[Subscriber]bool{}}
	for _, process := range cfg.Processes.Held() {
		if !process.PTY {
			continue
		}
		var state saved
		if err := json.Unmarshal(process.State, &state); err != nil {
			cfg.Log.Error("take over a terminal, it is closed", "err", err)
			_ = process.Close()
			continue
		}
		t := newTerminal(m, process, state)
		m.terminals[t.ID] = t
		go t.run()
	}
	return m
}

// environment is that of the programs. What the terminal around the daemon set for
// itself does not hold for ours.
func environment(from []string) []string {
	foreign := []string{
		"TERM", "COLORTERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID", "TMUX", "TMUX_PANE", "STY",
		"LINES", "COLUMNS", "PWD", "OLDPWD",
	}
	env := []string{"TERM=xterm-256color", "COLORTERM=truecolor"}
	locale := false
	for _, variable := range from {
		name, value, _ := strings.Cut(variable, "=")
		if slices.Contains(foreign, name) {
			continue
		}
		locale = locale || value != "" && (name == "LANG" || name == "LC_ALL" || name == "LC_CTYPE")
		env = append(env, variable)
	}
	if !locale {
		// Without one, shells take what is not ASCII apart.
		if runtime.GOOS == "darwin" {
			env = append(env, "LC_CTYPE=UTF-8")
		} else {
			env = append(env, "LC_CTYPE=C.UTF-8")
		}
	}
	return env
}

// Close saves the terminals for the next daemon, which they are left to.
func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range m.terminals {
		t.mu.Lock()
		if t.exit == nil {
			t.save()
		}
		t.mu.Unlock()
	}
}

// Options is a program to run.
type Options struct {
	// Cwd is an existing directory.
	Cwd        string
	Cols, Rows int
	// Path is the program; the user's login shell when empty.
	Path string
	Args []string
	// Env is where its environment comes from; Config.Env when nil.
	Env []string
	// Session is the omp session the program is for. Who opened it decides what
	// becomes of the terminal when the program ends: Close or Publish.
	Session string
	// Name is shown until the program sets a title; that of the program when empty.
	Name string
	// Commit: the program is omp commit, for the repository at Cwd.
	Commit bool
}

// Size checks the size of a terminal.
func Size(cols, rows int) (supervisor.Size, error) {
	if cols < 1 || rows < 1 || cols > maxSide || rows > maxSide {
		return supervisor.Size{}, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "Invalid terminal size"}
	}
	return supervisor.Size{Cols: uint16(cols), Rows: uint16(rows)}, nil
}

// Create runs a program in a new terminal. When it cannot start, the terminal says
// so like one whose program ended.
func (m *Manager) Create(o Options) (*Terminal, error) {
	size, err := Size(o.Cols, o.Rows)
	if err != nil {
		return nil, err
	}
	if o.Path == "" {
		o.Path, o.Args = cmp.Or(omp.Getenv(m.env)("SHELL"), "/bin/sh"), []string{"-l"}
	}
	env := m.env
	if o.Env != nil {
		env = environment(o.Env)
	}
	process := m.cfg.Processes.Start(supervisor.Spec{
		Path: o.Path, Args: o.Args, Dir: o.Cwd, Env: append(slices.Clip(env), "PWD="+o.Cwd), PTY: &size,
	})
	t := newTerminal(m, process, saved{
		ID: store.RandomID(), Cwd: o.Cwd, Name: cmp.Or(o.Name, filepath.Base(o.Path)), CreatedAt: time.Now().UnixMilli(), Size: size,
		Session: o.Session, Commit: o.Commit,
	})
	t.mu.Lock()
	// The supervisor ends what has no state when the daemon goes away.
	t.save()
	t.mu.Unlock()
	m.mu.Lock()
	m.terminals[t.ID] = t
	m.mu.Unlock()
	go t.run()
	m.publish()
	return t, nil
}

// Committing returns the terminal in which omp commit runs for the repository at root, or nil.
func (m *Manager) Committing(root string) *Terminal {
	wanted, err := os.Stat(root)
	if err != nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range m.terminals {
		if !t.Commit || t.Exit() != nil {
			continue
		}
		// Clients can know the same directory by different paths.
		if info, err := os.Stat(t.Cwd); err == nil && os.SameFile(info, wanted) {
			return t
		}
	}
	return nil
}

// OfSessions returns the terminals that were opened for sessions.
func (m *Manager) OfSessions() []*Terminal {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.DeleteFunc(slices.Collect(maps.Values(m.terminals)), func(t *Terminal) bool { return t.Session == "" })
}

func (m *Manager) Get(id string) (*Terminal, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t := m.terminals[id]; t != nil {
		return t, nil
	}
	return nil, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "This terminal no longer exists"}
}

// Close ends a terminal. While its shell runs a program in the foreground, it only
// does so when forced, and else returns the name of that.
func (t *Terminal) Close(force bool) (running string) {
	select {
	case <-t.ended:
	default:
		if !force {
			if t.Commit {
				return t.name
			}
			if group := t.process.Foreground(); group != 0 {
				return programName(group)
			}
		}
		_ = t.process.Close()
	}
	m := t.manager
	m.mu.Lock()
	delete(m.terminals, t.ID)
	m.mu.Unlock()
	m.publish()
	return ""
}

func programName(pid int) string {
	out, _ := exec.Command("ps", "-o", "comm=", "-p", strconv.Itoa(pid)).Output()
	if name := strings.TrimSpace(string(out)); name != "" {
		return filepath.Base(name)
	}
	return "A program"
}

// Watch subscribes to changes of the list and passes the current one to reply.
func (m *Manager) Watch(sub Subscriber, reply func(protocol.TerminalList)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.watchers[sub] = true
	reply(m.list())
}

// Drop removes a subscriber.
func (m *Manager) Drop(sub Subscriber) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.watchers, sub)
}

// list returns the terminals, the oldest first. Callers hold mu.
func (m *Manager) list() protocol.TerminalList {
	list := protocol.TerminalList{Terminals: make([]protocol.Terminal, 0, len(m.terminals))}
	for t := range maps.Values(m.terminals) {
		list.Terminals = append(list.Terminals, t.Describe())
	}
	slices.SortFunc(list.Terminals, func(a, b protocol.Terminal) int {
		return cmp.Or(cmp.Compare(a.CreatedAt, b.CreatedAt), cmp.Compare(a.ID, b.ID))
	})
	return list
}

// publish tells the watchers what the terminals are now.
func (m *Manager) publish() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.watchers) == 0 {
		return
	}
	data, _ := json.Marshal(m.list())
	for sub := range m.watchers {
		sub.Send("terminals", data)
	}
}

func (m *Manager) publishSoon() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.due {
		return
	}
	m.due = true
	time.AfterFunc(publishDelay, func() {
		m.mu.Lock()
		m.due = false
		m.mu.Unlock()
		m.publish()
	})
}
