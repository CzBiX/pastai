package hub

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"time"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/terminal"
)

const (
	// followInterval is how often the file of a session in the terminal UI is read.
	followInterval = 500 * time.Millisecond
	// startFailure is how soon a terminal UI that fails counts as not started. What
	// it wrote stays on screen then.
	startFailure = 15 * time.Second
	settleWait   = 3 * time.Second
)

// errInTerminal refuses what would start a second omp process for a session.
var errInTerminal = &protocol.Error{
	Code:    protocol.ErrorCodeSessionInUse,
	Message: "The session is open in the terminal UI. Close that to continue here",
}

func sessionBusy(message string) error {
	return &protocol.Error{Code: protocol.ErrorCodeSessionBusy, Message: message}
}

// OpenTerminal hands the session over to omp's terminal UI, in a new terminal. It
// belongs to that until the program ends. When it is open already, that terminal is
// returned.
func (s *Session) OpenTerminal(ctx context.Context, cols, rows int) (*terminal.Terminal, error) {
	if s.isAgent() {
		return nil, badRequest("The conversation of a subagent is read-only")
	}
	if _, err := terminal.Size(cols, rows); err != nil {
		return nil, err
	}
	s.awaitSettled()
	s.starting.Lock()
	defer s.starting.Unlock()
	s.mu.Lock()
	if t := s.terminal; t != nil {
		s.mu.Unlock()
		// Another client was first.
		if _, err := s.hub.cfg.Terminals.Get(t.ID); err != nil || t.Exit() != nil {
			return nil, sessionBusy("The terminal UI is still closing, try again in a moment")
		}
		return t, nil
	}
	s.publishChange(s.load())
	if s.path != "" && s.loadErr != nil {
		defer s.mu.Unlock()
		return nil, s.fileError()
	}
	work, cwd := s.unfinished(), s.tr.Meta.Cwd
	s.mu.Unlock()
	if work != "" {
		return nil, sessionBusy(work + ". Wait until it is done, or stop it, before opening the terminal UI")
	}
	if err := checkDirectory(cwd); err != nil {
		return nil, err
	}
	files, err := s.hub.lister.List()
	if err != nil {
		return nil, err
	}
	if next := omp.WentOn(files, s.id); next != nil {
		return nil, badRequest("The conversation went on in another session. Open that one in the terminal UI")
	}

	s.end()
	held, err := s.heldElsewhere(ctx)
	if err != nil {
		return nil, fmt.Errorf("check whether the session is in use: %w", err)
	}
	if held {
		return nil, s.inUse()
	}
	if err := s.keepBranch(ctx); err != nil {
		return nil, err
	}
	return s.openTerminal(cwd, cols, rows)
}

// awaitSettled gives omp the moment between the end of a turn, as clients see it, and
// the report that nothing of it is left.
func (s *Session) awaitSettled() {
	for deadline := time.Now().Add(settleWait); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		s.mu.Lock()
		settling := s.proc != nil && !s.proc.settled && !s.working && s.activity == ""
		s.mu.Unlock()
		if !settling {
			return
		}
	}
}

// unfinished names what would be lost with the process, empty when nothing would.
// Callers hold mu.
func (s *Session) unfinished() string {
	p := s.proc
	switch {
	case p == nil:
		return ""
	case len(s.requests) > 0:
		return "The agent waits for an answer"
	case s.btwRunning():
		return "A side question is being answered"
	case slices.ContainsFunc(s.agents, (*agent).running):
		return "A subagent is running"
	case slices.ContainsFunc(p.jobs, func(job protocol.Job) bool { return job.Status == protocol.JobStatusRunning }):
		return "A background task is running"
	case len(s.userShells) > 0:
		return "A command is running"
	case !s.settled() || s.activity != "" || s.rpc.IsCompacting || len(s.rpc.QueuedMessages.Steering)+len(s.rpc.QueuedMessages.FollowUp) > 0:
		return "The agent is working"
	}
	return ""
}

// keepBranch has omp record the branch shown here when that is not the one the file
// ends on: the terminal UI opens there. Callers hold starting, and no process runs.
func (s *Session) keepBranch(ctx context.Context) error {
	picked := func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.tr.Picked() != ""
	}
	if !picked() {
		return nil
	}
	p, err := s.start(ctx)
	if err != nil {
		return err
	}
	err = p.runExtension(ctx, omp.KeepBranchCommand, "")
	s.end()
	if err != nil {
		return &protocol.Error{
			Code: protocol.ErrorCodeInternal, Message: "The terminal UI cannot open at the branch shown here: " + err.Error(),
		}
	}
	if picked() {
		return errors.New("omp did not keep the branch shown here, so the terminal UI would open another one")
	}
	held, err := s.heldElsewhere(ctx)
	if err == nil && held {
		err = s.inUse()
	}
	return err
}

// openTerminal starts the terminal UI. Callers hold starting; no other omp has the
// session.
func (s *Session) openTerminal(cwd string, cols, rows int) (*terminal.Terminal, error) {
	h := s.hub
	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		return nil, errors.New("the daemon is shutting down")
	}
	s.mu.Lock()
	// A path is what omp cannot mistake for the start of another id. It exits when
	// the model of the session is gone and it may not take another one.
	args := []string{"--resume", s.path}
	if s.path == "" {
		args = []string{"--session-id", s.id}
		if s.model != nil {
			args = append(args, "--model", s.model.Provider+"/"+s.model.ModelID)
		}
		if s.thinking != "" {
			args = append(args, "--thinking", s.thinking)
		}
	}
	s.mu.Unlock()
	t, err := h.cfg.Terminals.Create(terminal.Options{
		Cwd: cwd, Cols: cols, Rows: rows, Path: h.cfg.Omp, Args: args, Env: h.cfg.Env, Session: s.id,
	})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.enter(t)
	s.publishState()
	return t, nil
}

// enter gives the session to a terminal until that ends. Callers hold mu.
func (s *Session) enter(t *terminal.Terminal) {
	s.terminal, s.held = t, false
	s.hub.following.Go(func() { s.watchTerminal(t) })
}

// restoreTerminals gives sessions back to the terminal UIs that outlived the last
// daemon, before a client can start another omp for them.
func (h *Hub) restoreTerminals() {
	for _, t := range h.cfg.Terminals.OfSessions() {
		s := h.adopt(t.Session, h.path(t.Session), t.Cwd)
		s.mu.Lock()
		s.load()
		s.enter(t)
		s.mu.Unlock()
	}
	h.touch()
}

// path is the file of a session as of the last scan.
func (h *Hub) path(id string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.paths[id]
}

// watchTerminal shows what the terminal UI writes, until it ends.
func (s *Session) watchTerminal(t *terminal.Terminal) {
	ticker := time.NewTicker(followInterval)
	defer ticker.Stop()
	for tick := 1; ; tick++ {
		select {
		case <-s.hub.ctx.Done():
			return
		case <-t.Ended():
			s.leave(t)
			return
		case <-ticker.C:
			// Not every time: it looks at all sessions.
			if s.locate() && tick%4 == 0 {
				s.hub.refresh()
			}
			s.mu.Lock()
			if len(s.subs) > 0 {
				s.publishChange(s.load())
			}
			s.publishState()
			s.mu.Unlock()
		}
	}
}

// locate finds the file of a draft that got its first message, or of a session that
// moved to another directory, in the last scan. It reports whether it is missing.
func (s *Session) locate() (missing bool) {
	found := s.hub.path(s.id)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.path != "" && !gone(s.path) {
		return false
	}
	if found == "" || gone(found) {
		return true
	}
	s.path = found
	return false
}

func gone(path string) bool {
	_, err := os.Stat(path)
	return errors.Is(err, fs.ErrNotExist)
}

// leave takes the session back after its terminal UI ended.
func (s *Session) leave(t *terminal.Terminal) {
	s.starting.Lock()
	defer s.starting.Unlock()
	s.hub.refresh()
	missing := s.locate()
	s.mu.Lock()
	s.terminal, s.leftAt = nil, time.Now()
	deleted := missing && !s.draft()
	if deleted {
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeMoved, Reason: protocol.MoveReasonDeleted})
	} else {
		if missing {
			s.path = ""
		}
		s.publishChange(s.load())
		s.loadAgents()
		s.publishState()
		if missing && len(s.subs) > 0 {
			go s.warm()
		}
	}
	s.mu.Unlock()
	if deleted {
		s.hub.forget(s.id)
		// Clients go back to the session when they hear of the terminal's end, if it is
		// still listed.
		s.hub.refresh()
	}
	s.hub.touch()
	if exit := t.Exit(); exit.Code != 0 && t.Age() < startFailure {
		t.Publish()
	} else {
		t.Close(true)
	}
}

// terminalStatus is the status of a session whose file says status, given what the
// terminal UI does with it. That can also be in another session by now. Callers
// hold mu.
func (s *Session) terminalStatus(status protocol.SessionStatus) protocol.SessionStatus {
	if s.terminal == nil || status != protocol.SessionStatusInterrupted {
		return status
	}
	switch omp.ParseTitle(s.terminal.Title()) {
	case omp.TitleIdle:
		return status
	case omp.TitleAttention:
		return protocol.SessionStatusNeedsInput
	}
	return protocol.SessionStatusWorking
}

// TerminalWorks reports whether closing a terminal would stop an agent.
func (h *Hub) TerminalWorks(t *terminal.Terminal) bool {
	if t.Session == "" || t.Exit() != nil {
		return false
	}
	switch omp.ParseTitle(t.Title()) {
	case omp.TitleIdle:
		return false
	case omp.TitleWorking, omp.TitleAttention:
		return true
	}
	s, err := h.session(t.Session)
	if err != nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.publishChange(s.load())
	return s.tr.Meta.Status == omp.StatusInterrupted
}
