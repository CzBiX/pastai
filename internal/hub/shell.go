package hub

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/store"
)

const (
	shellColumns    = 80
	minShellColumns = 20
	maxShellColumns = 300
)

// shell is a command the user runs with `!`, until the transcript has it: omp
// records one that ends during a turn after that turn.
type shell struct {
	protocol.Shell
	// RecordedAt is the time of its message, once there is one.
	RecordedAt int64 `json:"recordedAt,omitempty"`
}

// shellReport is what the extension says about a command.
type shellReport struct {
	shell
	SessionID string `json:"sessionId"`
	// Settled: nothing more follows.
	Settled bool `json:"settled"`
	// Cwd is where a cd went.
	Cwd   string `json:"cwd"`
	Error string `json:"error"`
}

// shellCommand returns the command of a message that starts with `!`, or with `!!`
// when the model is not to see it.
func shellCommand(text string) (command string, excluded, ok bool) {
	rest, ok := strings.CutPrefix(text, "!")
	if !ok {
		return "", false, false
	}
	rest, excluded = strings.CutPrefix(rest, "!")
	command = strings.TrimSpace(rest)
	return command, excluded, command != ""
}

// runShell starts a command of the user, beside a turn if one is running.
func (s *Session) runShell(ctx context.Context, command string, excluded bool, columns int) error {
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	running := s.shellRunning()
	p.activeAt = time.Now()
	s.mu.Unlock()
	if running {
		return badRequest("A command is already running. Stop it first")
	}
	if columns <= 0 {
		columns = shellColumns
	}
	args, err := json.Marshal(map[string]any{
		"id": store.RandomID(), "command": command, "excluded": excluded,
		"columns": min(max(columns, minShellColumns), maxShellColumns),
	})
	if err != nil {
		return err
	}
	return p.runExtension(ctx, omp.ShellCommand, string(args))
}

// StopShell ends the command of the user. What it printed is recorded.
func (s *Session) StopShell(ctx context.Context) error {
	p, err := s.current()
	if err != nil {
		return err
	}
	return rpcError(p.client.AbortBash(ctx))
}

// shellRunning reports whether a command of the user runs. Callers hold mu.
func (s *Session) shellRunning() bool {
	return slices.ContainsFunc(s.userShells, func(run *shell) bool { return run.EndedAt == 0 })
}

// setShell takes the extension's report of a command. Callers hold gate.
func (p *proc) setShell(text string) {
	s := p.session
	var report shellReport
	if err := json.Unmarshal([]byte(text), &report); err != nil {
		p.hub.cfg.Log.Warn("read the command of the user", "session", s.id, "err", err)
		return
	}
	if report.SessionID != s.id {
		// It belongs to the session the process has left, which records it.
		return
	}
	s.mu.Lock()
	p.activeAt = time.Now()
	if report.Error != "" {
		s.notice("error", report.Error)
	} else {
		run := report.shell
		at := slices.IndexFunc(s.userShells, func(known *shell) bool { return known.ID == run.ID })
		if at < 0 {
			s.userShells = append(s.userShells, &run)
		} else {
			s.userShells[at] = &run
		}
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeShell, Shell: &run.Shell})
	}
	s.mu.Unlock()
	if report.EndedAt == 0 && !report.Settled {
		return
	}
	p.sync(p.hub.ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	if report.Settled {
		s.endShells(func(run *shell) bool { return run.ID == report.ID })
	}
	switch {
	case report.Cwd == "":
	case s.working:
		// /move would stop the turn that began meanwhile.
		s.notice("warning", "The agent began to work, so the session stays in its directory")
	default:
		go p.follow(report.Cwd)
	}
}

// endShells drops commands from the screen. Callers hold mu.
func (s *Session) endShells(done func(*shell) bool) {
	s.userShells = slices.DeleteFunc(s.userShells, func(run *shell) bool {
		if !done(run) {
			return false
		}
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeShellEnd, RequestID: run.ID})
		return true
	})
}

// shellRecorded reports whether the transcript has the message of a command.
// Callers hold mu.
func (s *Session) shellRecorded(run *shell) bool {
	if run.RecordedAt == 0 {
		return false
	}
	return slices.ContainsFunc(s.tr.Items(), func(item *protocol.Item) bool {
		return item.Kind == protocol.ItemKindShell && item.Time == run.RecordedAt
	})
}

// follow moves the session to the directory a cd of the user went to, as omp's
// terminal UI does.
func (p *proc) follow(cwd string) {
	_, err := p.switching(p.hub.ctx, func() error {
		_, err := p.client.Prompt(p.hub.ctx, omprpc.PromptCommand{Message: "/move " + cwd})
		return err
	})
	if err != nil {
		p.failed("/move", err)
	}
}
