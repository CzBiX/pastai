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
)

// agentInterval batches the progress of subagents.
const agentInterval = time.Second

// agent is a subagent with its session file.
type agent struct {
	protocol.Subagent
	File string `json:"file"`
}

// agentSeparator stands between the id of a session and that of its subagent, in
// the id under which the subagent's own conversation is shown.
const agentSeparator = "/"

func (a *agent) running() bool {
	return a.Status == protocol.SubagentStatusRunning || a.Status == protocol.SubagentStatusPending
}

// watchAgents has omp report its subagents.
func (p *proc) watchAgents(ctx context.Context) error {
	_, err := p.client.SetSubagentSubscription(ctx, omprpc.SetSubagentSubscriptionCommand{Level: omprpc.SubagentSubscriptionLevelProgress})
	return err
}

// agent returns a subagent by id, nil when unknown. Callers hold mu.
func (s *Session) agent(id string) *agent {
	at := slices.IndexFunc(s.agents, func(a *agent) bool { return a.ID == id })
	if at < 0 {
		return nil
	}
	return s.agents[at]
}

// loadAgents reads the subagents from their files. What the process reported
// about one is newer and says more. Callers hold mu.
func (s *Session) loadAgents() {
	if s.path == "" || s.isAgent() {
		return
	}
	var changed []*agent
	for _, file := range omp.ReadAgents(s.path) {
		known := s.agent(file.ID)
		if known != nil && (s.proc != nil || !known.running()) {
			continue
		}
		found := &agent{File: file.Path, Subagent: protocol.Subagent{
			ID: file.ID, Agent: file.Agent, Task: file.Task, Model: file.Model, ToolCallID: file.ToolCallID,
			StartedAt: file.Started.UnixMilli(), EndedAt: file.Ended.UnixMilli(), Status: protocol.SubagentStatusCompleted,
		}}
		switch {
		case file.Status == omp.StatusError:
			found.Status = protocol.SubagentStatusFailed
		case file.Status == omp.StatusAborted:
			found.Status = protocol.SubagentStatusAborted
		case file.Status == omp.StatusComplete:
		case s.held || s.terminal != nil:
			found.Status, found.EndedAt = protocol.SubagentStatusRunning, 0
		default:
			found.Status = protocol.SubagentStatusAborted
		}
		if known == nil {
			s.agents = append(s.agents, found)
		} else if *known == *found {
			continue
		} else {
			*known = *found
		}
		changed = append(changed, found)
		go s.hub.followAgent(s.id, *found)
	}
	s.publishAgents(changed)
}

// publishAgents sends subagents that are new or changed. Callers hold mu.
func (s *Session) publishAgents(changed []*agent) {
	if len(changed) == 0 {
		return
	}
	event := protocol.SessionEvent{Type: protocol.SessionEventTypeAgents}
	for _, a := range changed {
		event.Agents = append(event.Agents, a.Subagent)
	}
	s.publish(event)
}

// abandonAgents ends the subagents of a process that is gone. Callers hold mu.
func (s *Session) abandonAgents() {
	var changed []*agent
	for _, a := range s.agents {
		if a.running() {
			a.Status, a.EndedAt, a.Activity, a.Retry = protocol.SubagentStatusAborted, time.Now().UnixMilli(), "", nil
			changed = append(changed, a)
		}
	}
	s.publishAgents(changed)
	for _, a := range changed {
		go s.hub.followAgent(s.id, *a)
	}
}

func (p *proc) agentLifecycle(v omprpc.SubagentLifecyclePayload) {
	s := p.session
	now := time.Now().UnixMilli()
	s.mu.Lock()
	a := s.agent(v.ID)
	started := v.Status == omprpc.SubagentLifecycleStatusStarted
	if a == nil {
		a = &agent{Subagent: protocol.Subagent{ID: v.ID, StartedAt: now}}
		s.agents = append(s.agents, a)
	} else if started && !a.running() {
		// A message woke it up again.
		a.StartedAt, a.EndedAt = now, 0
	}
	a.Agent, a.Status = v.Agent, protocol.SubagentStatus(v.Status)
	if started {
		a.Status = protocol.SubagentStatusRunning
	} else {
		a.EndedAt, a.Activity, a.Retry = now, "", nil
	}
	if v.SessionFile != nil {
		a.File = *v.SessionFile
	}
	if v.ParentToolCallID != nil {
		a.ToolCallID = *v.ParentToolCallID
	}
	if v.Description != nil {
		a.Task = omp.CleanLine(*v.Description)
	}
	delete(p.agentsLate, v.ID)
	s.publishAgents([]*agent{a})
	shown := *a
	s.mu.Unlock()
	p.hub.followAgent(s.id, shown)
}

// agentProgress notes how far a subagent is; flushAgents shows it.
func (p *proc) agentProgress(v omprpc.SubagentProgressPayload) {
	var progress struct {
		ID         string  `json:"id"`
		Status     string  `json:"status"`
		LastIntent string  `json:"lastIntent"`
		Stage      string  `json:"stage"`
		Tool       string  `json:"currentTool"`
		ToolIntent string  `json:"currentToolIntent"`
		ToolCount  int     `json:"toolCount"`
		Tokens     int64   `json:"tokens"`
		Cost       float64 `json:"cost"`
		DurationMs float64 `json:"durationMs"`
		Model      string  `json:"resolvedModel"`
		Retry      *struct {
			Attempt     int     `json:"attempt"`
			MaxAttempts int     `json:"maxAttempts"`
			StartedAt   float64 `json:"startedAtMs"`
			DelayMs     float64 `json:"delayMs"`
			Error       string  `json:"errorMessage"`
		} `json:"retryState"`
	}
	raw, _ := json.Marshal(v.Progress)
	if err := json.Unmarshal(raw, &progress); err != nil || progress.ID == "" {
		p.hub.cfg.Log.Warn("read the progress of a subagent", "session", p.session.id, "err", err)
		return
	}
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	a := s.agent(progress.ID)
	if a == nil {
		a = &agent{Subagent: protocol.Subagent{
			ID: progress.ID, Status: protocol.SubagentStatusRunning, StartedAt: time.Now().UnixMilli() - int64(progress.DurationMs),
		}}
		s.agents = append(s.agents, a)
	} else if !a.running() {
		// It ended; this was on its way.
		return
	}
	a.Agent, a.Tools, a.Tokens, a.Cost = v.Agent, progress.ToolCount, progress.Tokens, progress.Cost
	// How it ended comes with its own event.
	if progress.Status == string(protocol.SubagentStatusPending) {
		a.Status = protocol.SubagentStatusPending
	} else {
		a.Status = protocol.SubagentStatusRunning
	}
	if progress.Model != "" {
		a.Model = progress.Model
	}
	if v.SessionFile != nil {
		a.File = *v.SessionFile
	}
	if v.ParentToolCallID != nil {
		a.ToolCallID = *v.ParentToolCallID
	}
	if a.Task == "" {
		task := v.Task
		if v.Assignment != nil {
			task = *v.Assignment
		}
		a.Task = omp.TaskSummary(task)
	}
	a.Activity = ""
	for _, text := range []string{progress.Stage, progress.ToolIntent, progress.LastIntent, progress.Tool} {
		if a.Activity = intentLine(omp.CleanLine(text)); a.Activity != "" {
			break
		}
	}
	a.Retry = nil
	if retry := progress.Retry; retry != nil {
		a.Retry = &protocol.Retry{
			At: int64(retry.StartedAt + retry.DelayMs), Attempt: retry.Attempt, MaxAttempts: retry.MaxAttempts, Error: omp.CleanLine(retry.Error),
		}
	}
	p.agentsLate[a.ID] = true
}

// flushAgents shows the progress noted since the last time. Callers hold gate.
func (p *proc) flushAgents() {
	if len(p.agentsLate) == 0 {
		return
	}
	s := p.session
	s.mu.Lock()
	var changed []*agent
	var shown []agent
	for _, a := range s.agents {
		if p.agentsLate[a.ID] {
			changed, shown = append(changed, a), append(shown, *a)
		}
	}
	clear(p.agentsLate)
	s.publishAgents(changed)
	s.mu.Unlock()
	for _, a := range shown {
		p.hub.followAgent(s.id, a)
	}
}

// StopAgent ends one subagent; the agent that started it goes on.
func (s *Session) StopAgent(ctx context.Context, id string) error {
	p, err := s.current()
	if err != nil {
		return err
	}
	cancelled, err := p.client.CancelSubagent(ctx, omprpc.CancelSubagentCommand{SubagentID: id})
	if err != nil {
		return rpcError(err)
	}
	if !cancelled {
		return badRequest("The subagent is not running")
	}
	return nil
}

// agentSession returns the conversation of a subagent. It is a session that is
// only read from its file, as the process of its parent writes it.
func (h *Hub) agentSession(id string) (*Session, error) {
	missing := &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Subagent not found"}
	parentID, agentID, _ := strings.Cut(id, agentSeparator)
	parent, err := h.session(parentID)
	if err != nil {
		return nil, err
	}
	parent.mu.Lock()
	a := parent.agent(agentID)
	if a == nil {
		parent.loadAgents()
		a = parent.agent(agentID)
	}
	var found agent
	if a != nil {
		found = *a
	}
	parent.mu.Unlock()
	// The file name comes from omp, never from the client.
	if found.File == "" {
		return nil, missing
	}
	s := h.adopt(id, found.File, "")
	s.follow(found)
	return s, nil
}

// followAgent shows on the subagent's own conversation, if a client has it open,
// what the parent learned about it.
func (h *Hub) followAgent(parentID string, a agent) {
	h.mu.Lock()
	s := h.sessions[parentID+agentSeparator+a.ID]
	h.mu.Unlock()
	if s != nil {
		s.follow(a)
	}
}

func (s *Session) follow(a agent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.self = &a.Subagent
	if len(s.subs) > 0 {
		s.publishChange(s.load())
		s.publishState()
	}
}

// isAgent reports whether the session is the conversation of a subagent.
func (s *Session) isAgent() bool { return strings.Contains(s.id, agentSeparator) }

func agentSessionStatus(status protocol.SubagentStatus) protocol.SessionStatus {
	switch status {
	case protocol.SubagentStatusPending, protocol.SubagentStatusRunning:
		return protocol.SessionStatusWorking
	case protocol.SubagentStatusFailed:
		return protocol.SessionStatusError
	case protocol.SubagentStatusAborted:
		return protocol.SessionStatusAborted
	}
	return protocol.SessionStatusIdle
}
