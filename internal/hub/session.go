package hub

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/store"
	"pastai/internal/terminal"
)

const (
	pageSize    = 60
	maxPageSize = 200
	ringEvents  = 2000
	ringBytes   = 4 << 20
	// heldRecheck is how often to look whether another omp let go of a session.
	heldRecheck  = 10 * time.Second
	maxPlanBytes = 256 << 10
	// longCall bounds commands that may run a model, such as /compact.
	longCall = 15 * time.Minute
)

type sentEvent struct {
	seq  int64
	data json.RawMessage
}

// Session is one conversation. mu guards everything below it and is never held
// across an omp call; events are published while holding it, so subscribers see
// them in order.
type Session struct {
	hub *Hub
	id  string

	// starting serializes starting, stopping and reopening the process.
	starting sync.Mutex

	mu    sync.Mutex
	epoch string
	seq   int64
	ring  []sentEvent
	size  int
	subs  map[Subscriber]bool

	path string
	tr   *omp.Transcript
	// loadErr is why the file cannot be shown.
	loadErr error

	proc *proc
	// spare is a process that could not open the session because its model is
	// missing; it lists the models to choose from.
	spare        *proc
	modelMissing string
	booting      bool
	held         bool
	heldAt       time.Time
	// terminal runs omp's terminal UI with the session. Until it ends, no other omp
	// process may be started for the session.
	terminal *terminal.Terminal
	// leftAt is when a process of this daemon left the session. omp's lease of it can
	// outlast that for a moment.
	leftAt time.Time
	// model and thinking were chosen for a draft, whose process keeps them to itself.
	model    *protocol.SetModelParams
	thinking string

	rpc      rpcState
	working  bool
	activity string
	retry    *protocol.Retry
	intents  intents
	live     *protocol.Live
	liveDone bool
	tools    []*protocol.ToolRun
	// shells is how far running bash calls are.
	shells   map[string]omp.ShellRun
	requests []*protocol.Request
	// userShells are commands of the user that the transcript does not have yet.
	userShells []*shell
	// btw is the side question on screen; it outlives the process.
	btw *protocol.BtwTopic
	// agents are the subagents, in the order they were started.
	agents []*agent
	// self is set when this is the conversation of a subagent.
	self      *protocol.Subagent
	sentState []byte
	sentRate  float64
	sentJobs  []protocol.Job
	// sentServices are those of the project, as subscribers know them.
	sentServices      []protocol.Service
	sentServicesError string
	// servicesDir is the directory they were looked up for.
	servicesDir string
	// lineage tells the services of this conversation from those of others.
	lineage omp.Lineage
	usedAt  time.Time
}

// rpcState is the part of get_state shown to users. The rest, like the system
// prompt and tool schemas, is large and not kept on the session.
type rpcState struct {
	SessionID               string
	SessionFile             string
	SessionName             string
	Model                   *rpcModel
	ThinkingLevel           string
	ConfiguredThinkingLevel string
	ThinkingLevels          []string
	IsStreaming             bool
	IsCompacting            bool
	IsSettled               bool
	ContinueShortcuts       []string
	PlanModeEnabled         bool
	QueuedMessages          struct {
		Steering    []string
		FollowUp    []string
		LiveSteered int
	}
	TodoPhases   []protocol.TodoPhase
	Advisors     []protocol.Advisor
	ContextUsage *rpcContextUsage
}

type rpcModel struct {
	Provider      string
	ID            string
	Name          string
	ContextWindow int64
}

type rpcContextUsage struct {
	Tokens        int64
	ContextWindow int64
}

func rpcStateFrom(state omprpc.SessionState) rpcState {
	out := rpcState{
		SessionID:         state.SessionID,
		IsStreaming:       state.IsStreaming,
		IsCompacting:      state.IsCompacting,
		IsSettled:         state.IsSettled,
		ContinueShortcuts: state.ContinueShortcuts,
		PlanModeEnabled:   state.PlanModeEnabled,
	}
	if state.SessionFile != nil {
		out.SessionFile = *state.SessionFile
	}
	if state.SessionName != nil {
		out.SessionName = *state.SessionName
	}
	if state.ThinkingLevel != nil {
		out.ThinkingLevel = string(*state.ThinkingLevel)
	}
	if state.ConfiguredThinkingLevel != nil {
		out.ConfiguredThinkingLevel = string(*state.ConfiguredThinkingLevel)
	}
	if len(state.ThinkingLevels) > 0 {
		out.ThinkingLevels = make([]string, len(state.ThinkingLevels))
		for i, level := range state.ThinkingLevels {
			out.ThinkingLevels[i] = string(level)
		}
	}
	if state.Model != nil {
		var window int64
		if state.Model.ContextWindow != nil {
			window = *state.Model.ContextWindow
		}
		out.Model = &rpcModel{
			Provider: state.Model.Provider, ID: state.Model.ID, Name: state.Model.Name, ContextWindow: window,
		}
	}
	out.QueuedMessages.Steering = state.QueuedMessages.Steering
	out.QueuedMessages.FollowUp = state.QueuedMessages.FollowUp
	out.QueuedMessages.LiveSteered = int(state.QueuedMessages.LiveSteered)
	if len(state.TodoPhases) > 0 {
		out.TodoPhases = make([]protocol.TodoPhase, len(state.TodoPhases))
		for i, phase := range state.TodoPhases {
			tasks := make([]protocol.TodoTask, len(phase.Tasks))
			for j, task := range phase.Tasks {
				tasks[j] = protocol.TodoTask{Content: task.Content, Status: string(task.Status)}
			}
			out.TodoPhases[i] = protocol.TodoPhase{Name: phase.Name, Tasks: tasks}
		}
	}
	if len(state.Advisors) > 0 {
		out.Advisors = make([]protocol.Advisor, len(state.Advisors))
		for i, advisor := range state.Advisors {
			converted := protocol.Advisor{Name: advisor.Name, Status: protocol.AdvisorStatus(advisor.Status)}
			if advisor.Model != nil {
				converted.Model = &protocol.ModelRef{Provider: advisor.Model.Provider, ID: advisor.Model.ID}
			}
			out.Advisors[i] = converted
		}
	}
	if state.ContextUsage != nil {
		out.ContextUsage = &rpcContextUsage{
			Tokens: state.ContextUsage.Tokens, ContextWindow: state.ContextUsage.ContextWindow,
		}
	}
	return out
}

func newUUID() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func newSession(h *Hub, id, path, cwd string) *Session {
	return &Session{
		hub: h, id: id, epoch: store.RandomID(), subs: map[Subscriber]bool{},
		path: path, tr: omp.NewTranscript(cwd), usedAt: time.Now(),
	}
}

func (s *Session) keep() {
	s.mu.Lock()
	s.usedAt = time.Now()
	s.mu.Unlock()
}

// ours reports whether an omp process of this daemon has the session.
func (s *Session) ours() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.proc != nil || s.terminal != nil
}

func (s *Session) unused() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	after := forgetAfter
	if s.path == "" {
		after = forgetDraftAfter
	}
	return s.proc == nil && s.spare == nil && s.terminal == nil && !s.booting && len(s.subs) == 0 && time.Since(s.usedAt) > after
}

// fed reports whether an omp process of this daemon tells about the session, so
// that its file is not needed.
func (s *Session) fed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.proc != nil
}

// describe overlays what only the live session knows on its list row. It
// reports false when the session has nothing to list: before the first message
// it is a draft, also when omp already runs for completions or a model choice.
func (s *Session) describe(sum *protocol.SessionSummary) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.state()
	sum.Terminal = state.Terminal
	// Without a row there is no file, also when it was deleted in the terminal UI.
	if s.proc != nil || s.booting || sum.Status == "" {
		sum.Status = state.Status
		if state.Title != "" {
			sum.Title = state.Title
		}
		if s.working && sum.Status == protocol.SessionStatusWorking {
			sum.TurnStartedAt = s.tr.TurnStart()
		}
	} else if s.terminal != nil {
		sum.Status = s.terminalStatus(sum.Status)
	} else if s.held && sum.Status == protocol.SessionStatusInterrupted {
		sum.Status = protocol.SessionStatusWorking
	}
	if sum.Cwd == "" {
		sum.Cwd = state.Cwd
	}
	if sum.CreatedAt == 0 {
		sum.CreatedAt = s.usedAt.UnixMilli()
		sum.ModifiedAt = s.usedAt.UnixMilli()
	}
	return s.working || len(s.tr.Items()) > 0
}

// state assembles the published state. Callers hold mu.
func (s *Session) state() protocol.SessionState {
	meta := s.tr.Meta
	st := protocol.SessionState{
		Title: meta.Title, Cwd: meta.Cwd, Running: s.proc != nil, HeldElsewhere: s.held,
		ModelMissing: s.modelMissing, Model: meta.Model, Thinking: meta.Thinking, Todo: meta.Todo, Usage: meta.Usage,
		Queue: protocol.Queue{Steering: []string{}, FollowUp: []string{}}, Activity: s.activity, Retry: s.retry,
	}
	if s.terminal != nil {
		st.Terminal = s.terminal.ID
	}
	if meta.Context > 0 {
		st.Context = &protocol.ContextUsage{Tokens: meta.Context}
	}
	if s.proc != nil {
		rpc := &s.rpc
		if rpc.SessionName != "" {
			st.Title = omp.CleanLine(rpc.SessionName)
		}
		if rpc.Model != nil {
			st.Model = &protocol.ModelRef{Provider: rpc.Model.Provider, ID: rpc.Model.ID, Name: rpc.Model.Name}
		}
		st.Thinking = rpc.ConfiguredThinkingLevel
		if st.Thinking == "" {
			st.Thinking = rpc.ThinkingLevel
		}
		st.ThinkingLevels = rpc.ThinkingLevels
		st.PlanMode = rpc.PlanModeEnabled
		st.Advisors = rpc.Advisors
		st.Todo = rpc.TodoPhases
		st.Queue.Steering = append(st.Queue.Steering, rpc.QueuedMessages.Steering...)
		st.Queue.FollowUp = append(st.Queue.FollowUp, rpc.QueuedMessages.FollowUp...)
		st.Queue.LiveSteered = rpc.QueuedMessages.LiveSteered
		if rpc.ContextUsage != nil {
			st.Context = &protocol.ContextUsage{Tokens: rpc.ContextUsage.Tokens, Window: rpc.ContextUsage.ContextWindow}
		}
	}
	switch {
	case len(s.requests) > 0:
		st.Status = protocol.SessionStatusNeedsInput
	case s.booting:
		st.Status = protocol.SessionStatusStarting
	case s.working || s.activity != "":
		st.Status = protocol.SessionStatusWorking
	default:
		st.Status = s.terminalStatus(summaryStatus(meta.Status))
	}
	if s.working {
		st.Intent = s.intents.line()
	}
	if self := s.self; self != nil {
		st.Subagent, st.Status, st.Intent, st.Retry = self, agentSessionStatus(self.Status), self.Activity, self.Retry
		return st
	}
	// While omp starts the conversation is still the same.
	if st.Status == protocol.SessionStatusIdle || st.Status == protocol.SessionStatusStarting {
		st.Predictions = meta.Predictions
	}
	return st
}

// publish sends an event to subscribers and keeps it for reconnects. Callers hold mu.
func (s *Session) publish(ev protocol.SessionEvent) {
	s.seq++
	ev.SessionID, ev.Seq = s.id, s.seq
	data, err := json.Marshal(ev)
	if err != nil {
		s.hub.cfg.Log.Error("encode event", "type", ev.Type, "err", err)
		return
	}
	s.ring = append(s.ring, sentEvent{s.seq, data})
	s.size += len(data)
	drop := 0
	for len(s.ring)-drop > ringEvents || s.size > ringBytes && len(s.ring)-drop > 1 {
		s.size -= len(s.ring[drop].data)
		drop++
	}
	if drop > 0 {
		s.ring = slices.Delete(s.ring, 0, drop)
	}
	for sub := range s.subs {
		sub.Send("session", data)
	}
}

// publishState sends the state when it changed. Callers hold mu.
func (s *Session) publishState() {
	st := s.state()
	data, _ := json.Marshal(st)
	if bytes.Equal(data, s.sentState) {
		return
	}
	s.sentState = data
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeState, State: &st})
	s.hub.touch()
	if len(s.subs) > 0 && s.servicesDir != s.tr.Meta.Cwd {
		s.publishServices()
	}
}

// rate is the generation speed the process reported last. Callers hold mu.
func (s *Session) rate() float64 {
	if s.proc == nil {
		return 0
	}
	return s.proc.rate
}

// publishRate sends the generation speed when it changed. It is no part of the
// state: it changes every second, and the session list does not show it. Callers
// hold mu.
func (s *Session) publishRate() {
	if rate := s.rate(); rate != s.sentRate {
		s.sentRate = rate
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeRate, Rate: rate})
	}
}

func (s *Session) publishChange(change omp.Change) {
	if change.Reset {
		page := s.tr.Page("", pageSize)
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeReset, Page: &page})
		return
	}
	if len(change.Appended) == 0 {
		return
	}
	items := make([]protocol.Item, len(change.Appended))
	for i, item := range change.Appended {
		items[i] = s.tr.Show(item)
		if omp.StartsTurn(item) {
			// The list shows how long the turn takes.
			s.hub.touch()
		}
	}
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeItems, Items: items})
}

func (s *Session) notice(level, text string) {
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeNotice, Notice: &protocol.Notice{Level: level, Text: text}})
}

// load reads the session file when no process feeds the transcript. A process
// that is starting already writes to the file, on the branch it opened with:
// reading that would drop the picked branch before omp is moved there. Callers
// hold mu.
func (s *Session) load() omp.Change {
	if s.proc != nil || s.booting || s.path == "" {
		return omp.Change{}
	}
	change, err := s.tr.Load(s.path)
	s.loadErr = err
	return change
}

// maintain runs periodically; it reports whether the session can be forgotten.
func (s *Session) maintain(idle time.Duration) bool {
	s.mu.Lock()
	p := s.proc
	if p == nil {
		if len(s.subs) > 0 {
			change := s.load()
			s.publishChange(change)
			if len(change.Appended) > 0 || change.Reset || s.held || s.terminal != nil {
				s.loadAgents()
			}
			s.publishState()
			if s.held && time.Since(s.heldAt) > heldRecheck {
				s.heldAt = time.Now()
				go s.checkHeld()
			}
		}
		s.mu.Unlock()
		return s.unused()
	}
	draft, since := s.draft(), p.activeAt
	if draft && s.usedAt.After(since) {
		// Counts from when it was last on screen: a reload or a locked phone keeps
		// the chosen model.
		since = s.usedAt
	}
	// The settings of a draft on screen come from its process alone.
	shown := draft && len(s.subs) > 0
	expired := s.settled() && !shown && time.Since(since) > idle
	s.mu.Unlock()
	if expired {
		s.hub.cfg.Log.Info("stopping idle session", "session", s.id)
		if draft {
			go s.discard()
		} else {
			go s.stop()
		}
	}
	return false
}

// draft reports whether the session has no message yet. Callers hold mu.
func (s *Session) draft() bool { return len(s.tr.Items()) == 0 }

// settled reports whether the process runs and has nothing to do. Callers hold mu.
func (s *Session) settled() bool {
	return s.proc != nil && s.proc.settled && !s.working && len(s.requests)+len(s.userShells) == 0 && !s.btwRunning()
}

// Subscribe registers sub and passes reply the snapshot, or an empty result
// after which the missed events follow. No event can fall in between.
func (s *Session) Subscribe(sub Subscriber, cursor *protocol.Cursor, reply func(protocol.SubscribeResult)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.publishChange(s.load())
	if s.loadErr != nil {
		return s.fileError()
	}
	if s.proc == nil {
		s.loadAgents()
	}
	s.publishState()
	s.publishServices()
	s.subs[sub] = true
	s.usedAt = time.Now()
	s.hub.services.touch()
	if s.proc == nil && s.terminal == nil && !s.booting && !s.isAgent() {
		if s.path != "" {
			go s.checkHeld()
		} else {
			go s.warm()
		}
	}
	if cursor != nil && cursor.Epoch == s.epoch && cursor.Seq <= s.seq &&
		(cursor.Seq == s.seq || len(s.ring) > 0 && s.ring[0].seq <= cursor.Seq+1) {
		reply(protocol.SubscribeResult{})
		for _, ev := range s.ring {
			if ev.seq > cursor.Seq {
				sub.Send("session", ev.data)
			}
		}
		return nil
	}
	snap := &protocol.Snapshot{
		Cursor: protocol.Cursor{Epoch: s.epoch, Seq: s.seq},
		Page:   s.tr.Page("", pageSize), State: s.state(), Live: s.live, Rate: s.rate(), Btw: s.btw, Jobs: s.jobs(), Services: s.sentServices, ServicesError: s.sentServicesError,
	}
	for _, tool := range s.tools {
		snap.Tools = append(snap.Tools, *tool)
	}
	for _, run := range s.userShells {
		snap.Shells = append(snap.Shells, run.Shell)
	}
	for _, a := range s.agents {
		snap.Agents = append(snap.Agents, a.Subagent)
	}
	for _, request := range s.requests {
		snap.Requests = append(snap.Requests, *request)
	}
	reply(protocol.SubscribeResult{Snapshot: snap})
	return nil
}

// warm starts omp for a draft on screen: only omp knows the model and the other
// settings a new session gets in its directory.
func (s *Session) warm() {
	if _, err := s.ensure(s.hub.ctx); err != nil {
		// The first message starts omp again and reports what is wrong.
		s.hub.cfg.Log.Warn("start omp for a new session", "session", s.id, "err", err)
	}
}

func (s *Session) fileError() error {
	var unsupported *omp.UnsupportedError
	switch {
	case errors.As(s.loadErr, &unsupported):
		return &protocol.Error{Code: protocol.ErrorCodeVersion, Message: unsupported.Error()}
	case errors.Is(s.loadErr, fs.ErrNotExist):
		return &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "The session file no longer exists"}
	}
	return s.loadErr
}

// Unsubscribe removes a subscriber, which may have lost its connection and return.
func (s *Session) Unsubscribe(sub Subscriber) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.subs[sub] {
		delete(s.subs, sub)
		s.usedAt = time.Now()
		s.hub.services.touch()
	}
}

// Close removes a subscriber whose user closed the session. A draft that nobody
// else shows no longer needs its process.
func (s *Session) Close(sub Subscriber) {
	s.Unsubscribe(sub)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.draft() && len(s.subs) == 0 && (s.booting || s.proc != nil) {
		go s.discard()
	}
}

// discard stops the process of a draft that is still unused and not on screen.
func (s *Session) discard() {
	s.starting.Lock()
	defer s.starting.Unlock()
	s.mu.Lock()
	unused := s.draft() && len(s.subs) == 0 && s.settled()
	s.mu.Unlock()
	if !unused {
		return
	}
	s.end()
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.subs) > 0 {
		// Opened again meanwhile.
		go s.warm()
	}
}

// checkHeld finds out whether another omp process owns the session.
func (s *Session) checkHeld() {
	held, err := s.heldElsewhere(s.hub.ctx)
	if err != nil {
		s.hub.cfg.Log.Warn("check session lease", "session", s.id, "err", err)
		return
	}
	s.setHeld(held)
}

// heldElsewhere asks omp whether another process has the session. The lease of our
// own that just ended does not count.
func (s *Session) heldElsewhere(ctx context.Context) (bool, error) {
	for {
		held, err := s.hub.leases(ctx, s.id)
		s.mu.Lock()
		ours := s.proc != nil || s.terminal != nil
		ending := time.Since(s.leftAt) < leaseLinger
		s.mu.Unlock()
		if err != nil || !held[s.id] || ours || !ending {
			return held[s.id] && !ours, err
		}
		time.Sleep(leaseRetry)
	}
}

func (s *Session) setHeld(held bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.proc == nil && s.terminal == nil && !s.booting {
		s.held = held
		s.publishState()
	}
}

func (s *Session) History(p protocol.HistoryParams) protocol.Page {
	limit := p.Limit
	if limit <= 0 || limit > maxPageSize {
		limit = pageSize
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if p.From != "" {
		if page, ok := s.tr.Span(p.From, p.Before); ok {
			return page
		}
	}
	return s.tr.Page(p.Before, limit)
}

func (s *Session) Images() protocol.ImagesResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	return protocol.ImagesResult{Images: s.tr.Images()}
}

func (s *Session) Item(id string) (*protocol.Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if item := s.tr.Item(id); item != nil {
		return item, nil
	}
	return nil, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Message not found"}
}

// Command presents the command of a bash call.
func (s *Session) Command(toolCallID string) (protocol.ShellView, error) {
	s.mu.Lock()
	call := s.tr.Call(toolCallID)
	if call == nil && s.live != nil {
		call = omp.FindCall(s.live.Blocks, toolCallID)
	}
	var args struct {
		Command string `json:"command"`
	}
	if call != nil && call.ToolName == "bash" {
		_ = json.Unmarshal(call.Args, &args)
	}
	run, live := s.shells[toolCallID]
	if !live {
		run = s.tr.ShellRun(toolCallID)
	}
	cwd := s.tr.Meta.Cwd
	s.mu.Unlock()
	if args.Command == "" {
		return protocol.ShellView{}, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Command not found"}
	}
	view := protocol.ShellView{Command: args.Command}
	if run.Trace != nil && run.Cwd != "" && run.Cwd != cwd {
		view.Cwd = run.Cwd
		if inside, err := filepath.Rel(cwd, run.Cwd); err == nil && filepath.IsLocal(inside) {
			view.Cwd = inside
		}
	}
	var err error
	view.Rows, view.Omitted, err = s.hub.shell.Present(args.Command, run.Trace, live)
	if err != nil {
		s.hub.cfg.Log.Warn("present shell command", "session", s.id, "err", err)
		return protocol.ShellView{}, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "omp could not present the command"}
	}
	return view, nil
}

// Image returns the bytes of an image block, or of an image file a form shows.
func (s *Session) Image(p protocol.BlobParams) ([]byte, string, error) {
	missing := &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Image not found"}
	var data []byte
	s.mu.Lock()
	cwd := s.tr.Meta.Cwd
	if p.Ref != "" {
		data = s.tr.Image(p.Ref)
	}
	s.mu.Unlock()
	if data == nil {
		var err error
		if p.Ref != "" {
			data, err = s.hub.cfg.Dirs.ReadBlob(p.Ref)
		} else {
			path := strings.TrimPrefix(p.Path, "file://")
			if !filepath.IsAbs(path) {
				path = filepath.Join(cwd, path)
			}
			info, statErr := os.Stat(path)
			if statErr != nil || !info.Mode().IsRegular() || info.Size() > protocol.MaxUpload {
				return nil, "", missing
			}
			data, err = os.ReadFile(path)
		}
		if err != nil {
			return nil, "", missing
		}
	}
	mime := http.DetectContentType(data)
	if !strings.HasPrefix(mime, "image/") {
		return nil, "", missing
	}
	return data, mime, nil
}

// ContextBreakdown only samples a live process; inspecting history must not start one.
func (s *Session) ContextBreakdown(ctx context.Context) (*protocol.ContextBreakdown, error) {
	s.mu.Lock()
	p := s.proc
	s.mu.Unlock()
	if p == nil {
		return nil, nil
	}
	// Do not return another session's context if a command moved the process.
	p.gate.Lock()
	defer p.gate.Unlock()
	s.mu.Lock()
	live := s.proc == p && !p.stopping.Load()
	s.mu.Unlock()
	if !live {
		return nil, nil
	}
	data, err := p.client.GetContextBreakdown(ctx)
	if err != nil {
		return nil, rpcError(err)
	}
	result := &protocol.ContextBreakdown{
		Window: data.ContextWindow, Used: data.UsedTokens, Available: data.FreeTokens, Reserved: data.AutoCompactBufferTokens,
		Categories: make([]protocol.ContextCategory, len(data.Categories)),
	}
	for i, category := range data.Categories {
		result.Categories[i] = protocol.ContextCategory{ID: string(category.ID), Label: category.Label, Tokens: category.Tokens}
	}
	return result, nil
}

// ensure returns the session's process, starting it when needed.
func (s *Session) ensure(ctx context.Context) (*proc, error) {
	if s.isAgent() {
		return nil, badRequest("The conversation of a subagent is read-only")
	}
	s.starting.Lock()
	defer s.starting.Unlock()
	return s.start(ctx)
}

// start is ensure for callers that hold starting.
func (s *Session) start(ctx context.Context) (*proc, error) {
	s.mu.Lock()
	if s.terminal != nil {
		s.mu.Unlock()
		return nil, errInTerminal
	}
	if s.proc != nil {
		p := s.proc
		s.mu.Unlock()
		return p, nil
	}
	if s.spare != nil {
		message := s.modelMissing
		s.mu.Unlock()
		return nil, &protocol.Error{Code: protocol.ErrorCodeModelUnavailable, Message: message}
	}
	s.publishChange(s.load())
	if s.path != "" && s.loadErr != nil {
		defer s.mu.Unlock()
		return nil, s.fileError()
	}
	path, cwd := s.path, s.tr.Meta.Cwd
	s.booting = true
	s.publishState()
	s.mu.Unlock()

	defer s.booted()
	return s.boot(ctx, path, cwd)
}

func (s *Session) booted() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.booting = false
	s.publishState()
}

func (s *Session) boot(ctx context.Context, path, cwd string) (*proc, error) {
	if err := checkDirectory(cwd); err != nil {
		return nil, err
	}
	s.mu.Lock()
	leaving := time.Since(s.leftAt) < leaseLinger
	s.mu.Unlock()
	// Nobody else knows the id of a draft.
	if path != "" || leaving {
		held, err := s.heldElsewhere(ctx)
		if err != nil {
			return nil, fmt.Errorf("check whether the session is in use: %w", err)
		}
		if held {
			return nil, s.inUse()
		}
	}
	if path == "" {
		p, err := s.hub.spawn(ctx, cwd, "--session-id", s.id)
		if err != nil {
			return nil, err
		}
		s.applyChoice(ctx, p)
		return p, s.attach(ctx, p)
	}
	p, err := s.hub.spawn(ctx, cwd)
	if err != nil {
		return nil, err
	}
	// Not --resume: it exits when the session's model is gone, while
	// switch_session can be repeated with another model.
	_, err = p.client.SwitchSession(ctx, omprpc.SwitchSessionCommand{SessionPath: &path})
	if failure := new(omprpc.CommandError); errors.As(err, &failure) && strings.HasPrefix(failure.Message, "Could not restore model") {
		message := "The session's model is unavailable: " + strings.TrimPrefix(failure.Message, "Could not restore model ")
		s.mu.Lock()
		s.spare, s.modelMissing = p, message
		s.mu.Unlock()
		return nil, &protocol.Error{Code: protocol.ErrorCodeModelUnavailable, Message: message}
	}
	if err != nil {
		p.client.Close()
		return nil, rpcError(err)
	}
	return p, s.attach(ctx, p)
}

// applyChoice gives a new process of a draft the model and thinking level chosen
// for it. The draft is usable without: the model may be gone.
func (s *Session) applyChoice(ctx context.Context, p *proc) {
	s.mu.Lock()
	model, thinking := s.model, s.thinking
	s.mu.Unlock()
	if model != nil {
		// Without the role, which the user's settings have since.
		params := omprpc.SetModelCommand{Provider: model.Provider, ModelID: model.ModelID}
		if _, err := p.client.SetModel(ctx, params); err != nil {
			s.hub.cfg.Log.Warn("set the model chosen for a draft", "session", s.id, "err", err)
		}
	}
	if thinking != "" {
		if err := p.client.SetThinkingLevel(ctx, omprpc.SetThinkingLevelCommand{Level: omprpc.ConfiguredThinkingLevel(thinking)}); err != nil {
			s.hub.cfg.Log.Warn("set the thinking level chosen for a draft", "session", s.id, "err", err)
		}
	}
}

func checkDirectory(cwd string) error {
	if info, err := os.Stat(cwd); err != nil || !info.IsDir() {
		return badRequest("Session directory not found: " + cwd)
	}
	return nil
}

// inUse notes that another omp has the session, and is the error for that.
func (s *Session) inUse() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.held = true
	s.publishState()
	return &protocol.Error{Code: protocol.ErrorCodeSessionInUse, Message: "The session is in use elsewhere"}
}

// attach makes p the session's process and starts handling its frames.
func (s *Session) attach(ctx context.Context, p *proc) error {
	p.session = s
	s.mu.Lock()
	picked := s.tr.Picked()
	s.mu.Unlock()
	if picked != "" {
		if _, err := p.navigate(ctx, picked); err != nil {
			p.client.Close()
			return err
		}
	}
	if err := p.bind(ctx, picked); err != nil {
		p.client.Close()
		return rpcError(err)
	}
	// From here on the process outlives the daemon.
	p.save(p.client.begin)
	go p.run()
	return nil
}

// stop ends the process and shows the session from its file again.
func (s *Session) stop() {
	s.starting.Lock()
	defer s.starting.Unlock()
	s.end()
}

// end is stop for callers that hold starting.
func (s *Session) end() {
	s.mu.Lock()
	p, spare := s.proc, s.spare
	s.spare, s.modelMissing = nil, ""
	s.mu.Unlock()
	if spare != nil {
		spare.client.Close()
	}
	if p != nil {
		p.stopping.Store(true)
		p.client.Close()
		<-p.finished
	}
}

// detach forgets the process: it ended or moved to another session. Callers hold mu.
func (s *Session) detach() {
	s.proc, s.rpc, s.leftAt = nil, rpcState{}, time.Now()
	s.working, s.activity, s.retry = false, "", nil
	s.setLive(nil)
	s.tools, s.shells = nil, nil
	for _, request := range s.requests {
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeRequestDone, RequestID: request.ID})
	}
	s.requests = nil
	s.endShells(func(*shell) bool { return true })
	s.abandonAgents()
	if s.btwRunning() {
		s.btwLast().Status = protocol.BtwStatusInterrupted
		s.setBtw(s.btw)
	}
	// omp writes the file with the first message; without one this is a draft again.
	if len(s.tr.Items()) == 0 {
		if _, err := os.Stat(s.path); errors.Is(err, fs.ErrNotExist) {
			s.path, s.tr = "", omp.NewTranscript(s.tr.Meta.Cwd)
		}
	}
	s.publishChange(s.load())
	s.publishState()
	s.publishRate()
	s.publishJobs()
}

func (s *Session) setLive(live *protocol.Live) {
	if live == nil && s.live == nil {
		return
	}
	s.live, s.liveDone = live, false
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeLive, Live: live})
}

// Prompt sends a message or slash command, or runs a shell command.
func (s *Session) Prompt(ctx context.Context, p protocol.PromptParams, images []omprpc.ImageContent) (protocol.PromptResult, error) {
	none := protocol.PromptResult{}
	text := strings.TrimSpace(p.Text)
	if text == "/new" && len(images) == 0 {
		id, err := s.next()
		return protocol.PromptResult{Local: true, SessionID: id}, err
	}
	// Only a page from before the command was added sends it; omp would pass it to the model.
	if text == "/close" && len(images) == 0 {
		return none, badRequest("Reload the page to use /close")
	}
	if question, ok := btwQuestion(text); ok {
		if len(images) > 0 {
			return none, badRequest("omp's RPC mode does not take images with /btw")
		}
		return protocol.PromptResult{Local: true}, s.AskBtw(ctx, protocol.BtwAskParams{Question: question})
	}
	if command, excluded, ok := shellCommand(text); ok {
		if len(images) > 0 {
			return none, badRequest("A shell command takes no images")
		}
		return protocol.PromptResult{Local: true}, s.runShell(ctx, command, excluded, p.Columns)
	}
	pr, err := s.ensure(ctx)
	if err != nil {
		return none, err
	}
	s.mu.Lock()
	resume := len(images) == 0 && slices.Contains(s.rpc.ContinueShortcuts, text)
	s.mu.Unlock()
	if resume {
		return none, s.Resume(ctx)
	}
	name, args, _ := strings.Cut(strings.TrimPrefix(text, "/"), " ")
	command := strings.HasPrefix(text, "/")
	if command && args == "" && len(images) == 0 {
		if run := ownCommands[name]; run != nil {
			return run(ctx, s, pr)
		}
	}
	if text == deleteCommand && len(images) == 0 {
		return deleteAndContinue(ctx, s, pr)
	}
	if command && slices.Contains(tuiCommands, name) {
		return none, &protocol.Error{Code: protocol.ErrorCodeTerminalOnly, Message: "/" + name + " is only available in omp's terminal UI"}
	}
	behavior := omprpc.StreamingBehaviorSteer
	if p.FollowUp {
		behavior = omprpc.StreamingBehaviorFollowUp
	}
	params := omprpc.PromptCommand{Message: p.Text, Images: images, StreamingBehavior: &behavior}
	pr.busy()
	send := func() (protocol.PromptResult, error) {
		ack, err := pr.client.Prompt(ctx, params)
		if err != nil {
			return none, rpcError(err)
		}
		return protocol.PromptResult{Local: ack.AgentInvoked != nil && !*ack.AgentInvoked}, nil
	}
	if command && slices.Contains(switchingCommands, name) {
		var result protocol.PromptResult
		_, err := pr.switching(ctx, func() (err error) {
			result, err = send()
			return err
		})
		return result, err
	}
	result, err := send()
	if err == nil && result.Local {
		pr.resync()
	}
	return result, err
}

// next opens a new session in the same directory. It needs no process.
func (s *Session) next() (string, error) {
	s.mu.Lock()
	s.publishChange(s.load())
	if s.loadErr != nil {
		defer s.mu.Unlock()
		return "", s.fileError()
	}
	s.mu.Unlock()
	return s.hub.Create(s.cwd())
}

// ownCommands are omp commands that RPC mode only offers as requests of their own.
var ownCommands = map[string]func(context.Context, *Session, *proc) (protocol.PromptResult, error){
	"clear": func(ctx context.Context, s *Session, p *proc) (protocol.PromptResult, error) {
		_, err := p.client.ClearContext(ctx)
		p.resync()
		return protocol.PromptResult{Local: true}, rpcError(err)
	},
	"fork": func(ctx context.Context, s *Session, p *proc) (protocol.PromptResult, error) {
		fork, err := s.Fork(ctx, "")
		return protocol.PromptResult{Local: true, SessionID: fork.SessionID}, err
	},
	"delete": deleteAndContinue,
}

// deleteCommand is how RPC mode offers /delete; it refuses while a turn runs.
const deleteCommand = "/session delete"

// deleteAndContinue is /delete: the process goes on in a new session.
func deleteAndContinue(ctx context.Context, s *Session, p *proc) (protocol.PromptResult, error) {
	_, err := s.delete(ctx, p, false)
	return protocol.PromptResult{Local: true}, err
}

// Delete deletes the session without going on in another one.
func (s *Session) Delete(ctx context.Context) error {
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	next, err := s.delete(ctx, p, true)
	if next != nil {
		next.stop()
		s.hub.forget(next.id)
	}
	return err
}

// delete has omp delete the session with its files, which moves the process to
// a new session. Like /delete in the TUI, it stops a running turn. With end it
// returns the new session, whose process the caller stops.
func (s *Session) delete(ctx context.Context, p *proc, end bool) (*Session, error) {
	// Queued messages would start another turn.
	if _, err := p.client.AbortAndRestoreQueue(ctx); err != nil {
		return nil, rpcError(err)
	}
	p.gate.Lock()
	defer p.gate.Unlock()
	p.flushDelta()
	// omp deletes the session it is in, which must still be this one.
	state, err := p.getState(ctx)
	if err != nil {
		return nil, rpcError(err)
	}
	if p.session != s || state.SessionID != s.id {
		return nil, badRequest("The conversation went on in another session; nothing was deleted")
	}
	_, err = p.client.Prompt(ctx, omprpc.PromptCommand{Message: deleteCommand})
	reason := protocol.MoveReasonDeleted
	_, statErr := os.Stat(state.SessionFile)
	gone := errors.Is(statErr, fs.ErrNotExist)
	if !gone {
		reason = protocol.MoveReasonCommand
	} else if end {
		p.stopping.Store(true)
	}
	// Even a failed command may have switched.
	p.verify(reason)
	if err != nil {
		return nil, rpcError(err)
	}
	if !gone || p.session == s {
		// omp says why in its command output.
		return nil, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "omp could not delete the session"}
	}
	s.hub.forget(s.id)
	if end {
		return p.session, nil
	}
	return nil, nil
}

var ownCommandHelp = []protocol.SlashCommand{
	{Name: "new", Description: "Start a new session in this directory"},
	{Name: "clear", Description: "Clear the context, keeping the transcript"},
	{Name: "fork", Description: "Copy this session into a new one"},
	{Name: "delete", Description: "Delete this session"},
	// The web app runs it by itself.
	{Name: "close", Description: "Close this tab, unless the agent is working"},
	{Name: "btw", Description: "Ask a side question, or browse this session's BTW history", Hint: "[question]"},
}

// tuiCommands exist only in omp's terminal UI; in RPC mode omp would pass them
// to the model as text.
var tuiCommands = []string{
	"agents", "branch", "cleanse", "exit", "extensions", "hotkeys", "login", "logout", "omfg", "pause",
	"precise", "quit", "resume", "schedule", "secrets", "settings", "setup", "skills", "tan", "tree", "vibe",
}

// switchingCommands may move the process to another session.
var switchingCommands = []string{"move", "cd", "wt", "worktree"}

func (s *Session) Resume(ctx context.Context) error {
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	p.busy()
	return rpcError(p.client.Resume(ctx))
}

func (s *Session) current() (*proc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.proc == nil {
		return nil, badRequest("The session is not running")
	}
	return s.proc, nil
}

// Abort stops the turn and takes queued messages back, as Esc does in the TUI.
func (s *Session) Abort(ctx context.Context) (protocol.AbortResult, error) {
	var result protocol.AbortResult
	p, err := s.current()
	if err != nil {
		return result, err
	}
	restored, err := p.client.AbortAndRestoreQueue(ctx)
	if err != nil {
		return result, rpcError(err)
	}
	for _, message := range slices.Concat(restored.Steering, restored.FollowUp) {
		result.Restored = append(result.Restored, protocol.RestoredMessage{Text: message.Text, Images: restoredImages(message.Images)})
	}
	return result, nil
}

// Answer answers a request; only the first answer counts.
func (s *Session) Answer(p protocol.AnswerParams) error {
	var response omprpc.RpcInboundVariant
	switch {
	case p.Cancelled:
		response = omprpc.CancelUiResponse{ID: p.RequestID}
	case p.Value != nil:
		response = omprpc.ValueUiResponse{ID: p.RequestID, Value: *p.Value}
	case p.Confirmed != nil:
		response = omprpc.ConfirmUiResponse{ID: p.RequestID, Confirmed: *p.Confirmed}
	case p.Data != nil:
		response = omprpc.DataUiResponse{ID: p.RequestID, Data: p.Data}
	default:
		return badRequest("The answer is missing")
	}
	s.mu.Lock()
	at := slices.IndexFunc(s.requests, func(r *protocol.Request) bool { return r.ID == p.RequestID })
	if at < 0 || s.proc == nil {
		s.mu.Unlock()
		return &protocol.Error{Code: protocol.ErrorCodeAlreadyHandled, Message: "This request was already handled"}
	}
	client := s.proc.client
	s.proc.activeAt = time.Now()
	s.removeRequest(at)
	s.mu.Unlock()
	if err := client.Send(response); err != nil {
		return err
	}
	// A restarted daemon must not ask again.
	client.mark()
	return nil
}

// removeRequest withdraws a request everywhere. Callers hold mu.
func (s *Session) removeRequest(at int) {
	id := s.requests[at].ID
	s.requests = slices.Delete(s.requests, at, at+1)
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeRequestDone, RequestID: id})
	s.publishState()
}

func (s *Session) RemoveQueued(ctx context.Context, p protocol.QueueParams) (protocol.DequeueResult, error) {
	pr, err := s.current()
	if err != nil {
		return protocol.DequeueResult{}, err
	}
	result, err := pr.client.RemoveQueuedMessage(ctx, omprpc.RemoveQueuedMessageCommand{
		Message: p.Message, Queue: omprpc.QueuedMessageQueue(p.Queue),
	})
	if err != nil {
		return protocol.DequeueResult{}, rpcError(err)
	}
	if !result.Removed {
		return protocol.DequeueResult{}, &protocol.Error{Code: protocol.ErrorCodeAlreadyHandled, Message: "This message was already sent"}
	}
	return protocol.DequeueResult{Images: restoredImages(result.Images), ImagesDropped: result.ImagesDropped != nil}, nil
}

func restoredImages(images []omprpc.ImageContent) []protocol.RestoredImage {
	var restored []protocol.RestoredImage
	for _, image := range images {
		restored = append(restored, protocol.RestoredImage{Mime: image.MimeType, Data: image.Data})
	}
	return restored
}

// PromoteQueued turns a follow-up into a steering message.
func (s *Session) PromoteQueued(ctx context.Context, p protocol.QueueParams) error {
	pr, err := s.current()
	if err != nil {
		return err
	}
	result, err := pr.client.PromoteQueuedMessage(ctx, omprpc.PromoteQueuedMessageCommand{Message: p.Message})
	if err != nil {
		return rpcError(err)
	}
	if !result.Promoted {
		return &protocol.Error{Code: protocol.ErrorCodeAlreadyHandled, Message: "This message was already sent"}
	}
	return nil
}

// Models searches omp's model picker.
func (s *Session) Models(ctx context.Context, m protocol.ModelsParams) (protocol.ModelsResult, error) {
	client, err := s.modelClient(ctx)
	if err != nil {
		return protocol.ModelsResult{}, err
	}
	// Everything: omp cannot filter, and cuts off the rest.
	command := omprpc.GetModelPickerCommand{Limit: omprpc.Ptr(int64(math.MaxInt32))}
	if m.Query != "" {
		command.Query = &m.Query
	}
	picker, err := client.GetModelPicker(ctx, command)
	if err != nil {
		return protocol.ModelsResult{}, rpcError(err)
	}
	// The SDK's ModelInfo omits the catalog's intelligence (`int`) score.
	catalog, err := client.Call(ctx, "get_available_models", nil, 0)
	if err != nil {
		return protocol.ModelsResult{}, rpcError(err)
	}
	return pickModels(picker, catalog, m)
}

func (s *Session) modelClient(ctx context.Context) (*client, error) {
	p, err := s.ensure(ctx)
	if err == nil {
		return p.client, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.spare != nil {
		return s.spare.client, nil
	}
	return nil, err
}

// SetModel changes the model, or opens a session whose own model is gone.
func (s *Session) SetModel(ctx context.Context, m protocol.SetModelParams) error {
	if opened, err := s.reopen(ctx, m); opened || err != nil {
		return err
	}
	p, err := s.ensure(ctx)
	if err != nil {
		// The session turned out to need this very model to open.
		if opened, reopenErr := s.reopen(ctx, m); opened || reopenErr != nil {
			return reopenErr
		}
		return err
	}
	params := omprpc.SetModelCommand{Provider: m.Provider, ModelID: m.ModelID}
	if m.Role != "" {
		params.Role = &m.Role
	}
	if _, err := p.client.SetModel(ctx, params); err != nil {
		return rpcError(err)
	}
	s.mu.Lock()
	s.model = &m
	s.mu.Unlock()
	p.resync()
	return nil
}

// reopen hands the waiting spare process the session with a replacement model.
func (s *Session) reopen(ctx context.Context, m protocol.SetModelParams) (bool, error) {
	s.starting.Lock()
	defer s.starting.Unlock()
	s.mu.Lock()
	p, path := s.spare, s.path
	if p == nil {
		s.mu.Unlock()
		return false, nil
	}
	s.booting = true
	s.publishState()
	s.mu.Unlock()
	defer s.booted()
	if _, err := p.client.SwitchSession(ctx, omprpc.SwitchSessionCommand{
		SessionPath: &path, Provider: &m.Provider, ModelID: &m.ModelID,
	}); err != nil {
		return false, rpcError(err)
	}
	s.mu.Lock()
	s.spare, s.modelMissing = nil, ""
	s.mu.Unlock()
	return true, s.attach(ctx, p)
}

func (s *Session) SetThinking(ctx context.Context, level string) error {
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	if err := p.client.SetThinkingLevel(ctx, omprpc.SetThinkingLevelCommand{Level: omprpc.ConfiguredThinkingLevel(level)}); err != nil {
		return rpcError(err)
	}
	s.mu.Lock()
	s.thinking = level
	s.mu.Unlock()
	p.resync()
	return nil
}

func (s *Session) Commands(ctx context.Context) (protocol.CommandsResult, error) {
	result := protocol.CommandsResult{Commands: slices.Clone(ownCommandHelp)}
	p, err := s.ensure(ctx)
	if err != nil {
		return result, err
	}
	commands, err := p.commands(ctx)
	if err != nil {
		return result, err
	}
	for _, command := range commands {
		if !slices.Contains(omp.OwnCommands, command.Name) {
			result.Commands = append(result.Commands, command)
		}
	}
	return result, nil
}

// commands are the slash commands omp knows, those of the extension included.
func (p *proc) commands(ctx context.Context) ([]protocol.SlashCommand, error) {
	available, err := p.client.GetAvailableCommands(ctx)
	if err != nil {
		return nil, rpcError(err)
	}
	commands := make([]protocol.SlashCommand, len(available))
	for i, command := range available {
		commands[i] = protocol.SlashCommand{Name: command.Name, Aliases: command.Aliases}
		if command.Description != nil {
			commands[i].Description = *command.Description
		}
		if command.Input != nil && command.Input.Hint != nil {
			commands[i].Hint = *command.Input.Hint
		}
		if len(command.Subcommands) > 0 {
			commands[i].Subcommands = make([]protocol.SlashSubcommand, len(command.Subcommands))
			for j, sub := range command.Subcommands {
				commands[i].Subcommands[j] = protocol.SlashSubcommand{Name: sub.Name}
				if sub.Description != nil {
					commands[i].Subcommands[j].Description = *sub.Description
				}
			}
		}
	}
	return commands, nil
}

// runExtension runs a command of the extension. When that was not loaded, omp
// would send the command to the model as a message.
func (p *proc) runExtension(ctx context.Context, name, args string) error {
	if !p.extended.Load() {
		commands, err := p.commands(ctx)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(commands, func(command protocol.SlashCommand) bool { return command.Name == name }) {
			return &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "The omp extension of Pastai is not loaded"}
		}
		p.extended.Store(true)
	}
	_, err := p.client.Prompt(ctx, omprpc.PromptCommand{Message: strings.TrimSpace("/" + name + " " + args)})
	return rpcError(err)
}

// Predict has omp predict the user's next message, once for each finished turn.
// The answer arrives with the state.
func (s *Session) Predict() {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch p := s.proc; {
	case p == nil:
	case p.settled:
		p.predict()
	default:
		p.predictLater = true
	}
}

// PredictWord completes the last word of a draft. It starts omp, which sending
// the draft needs anyway.
func (s *Session) PredictWord(ctx context.Context, text string) (protocol.PredictWordResult, error) {
	p, err := s.ensure(ctx)
	if err != nil {
		return protocol.PredictWordResult{}, err
	}
	s.mu.Lock()
	p.activeAt = time.Now()
	s.mu.Unlock()
	suffix, err := p.client.PredictWord(ctx, omprpc.PredictWordCommand{Text: text, Cursor: utf16Len(text)})
	return protocol.PredictWordResult{Suffix: deref(suffix)}, rpcError(err)
}

// AcceptWord tells omp that a completion was used, so it learns from it.
func (s *Session) AcceptWord(ctx context.Context, a protocol.AcceptWordParams) error {
	p, err := s.current()
	if err != nil {
		return err
	}
	return rpcError(p.client.PredictWordFeedback(ctx, omprpc.PredictWordFeedbackCommand{
		Text: a.Text, Cursor: utf16Len(a.Text), Suggestion: a.Suffix, Accepted: true,
	}))
}

func utf16Len(text string) int64 { return int64(len(utf16.Encode([]rune(text)))) }

// Rename sets the title, or has omp generate one when it is empty.
func (s *Session) Rename(ctx context.Context, title string) error {
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	if title = strings.TrimSpace(title); title != "" {
		if err := p.client.SetSessionName(ctx, omprpc.SetSessionNameCommand{Name: title}); err != nil {
			return rpcError(err)
		}
		p.resync()
		return nil
	}
	return rpcError(p.generateTitle(ctx, true))
}

// Fork copies the session, up to a reply if itemID names one, and moves the
// process to the copy.
func (s *Session) Fork(ctx context.Context, itemID string) (protocol.ForkResult, error) {
	p, err := s.ensure(ctx)
	if err != nil {
		return protocol.ForkResult{}, err
	}
	var command omprpc.ForkCommand
	if itemID != "" {
		s.mu.Lock()
		item := s.tr.Item(itemID)
		s.mu.Unlock()
		if item == nil || item.Kind != protocol.ItemKindAssistant {
			return protocol.ForkResult{}, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Message not found"}
		}
		command.EntryID = &itemID
	}
	id, err := p.switching(ctx, func() error {
		_, err := p.client.Fork(ctx, command)
		return rpcError(err)
	})
	return protocol.ForkResult{SessionID: id}, err
}

// Rewind goes back to before a user message and returns that message. What
// follows stays in the session as a branch.
func (s *Session) Rewind(ctx context.Context, itemID string) (protocol.RestoredMessage, error) {
	var message protocol.RestoredMessage
	p, err := s.ensure(ctx)
	if err != nil {
		return message, err
	}
	p.gate.Lock()
	defer p.gate.Unlock()
	if p.session != s {
		return message, errMoved
	}
	s.mu.Lock()
	item := s.tr.Item(itemID)
	s.mu.Unlock()
	if item == nil || item.Kind != protocol.ItemKindUser {
		return message, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Message not found"}
	}
	p.flushDelta()
	text, err := p.navigate(ctx, itemID)
	if err != nil {
		return message, err
	}
	s.mu.Lock()
	s.tr.Unpick()
	s.mu.Unlock()
	p.verify(protocol.MoveReasonCommand)
	if text == nil {
		return message, badRequest("omp cannot take this message back")
	}
	message.Text = *text
	for _, block := range item.Blocks {
		if block.Type != protocol.BlockTypeImage {
			continue
		}
		data, mime, err := s.Image(protocol.BlobParams{Ref: block.Ref})
		if err != nil {
			s.hub.cfg.Log.Warn("restore image", "session", s.id, "ref", block.Ref, "err", err)
			continue
		}
		message.Images = append(message.Images, protocol.RestoredImage{Mime: mime, Data: base64.StdEncoding.EncodeToString(data)})
	}
	return message, nil
}

// errMoved: the process went on to another session before the command ran.
var errMoved = &protocol.Error{Code: protocol.ErrorCodeSessionBusy, Message: "The session is busy, try again later"}

// SwitchBranch shows the branch that starts at an item, up to its newest entry.
// Without a process only the view changes; omp follows when it is started.
func (s *Session) SwitchBranch(ctx context.Context, itemID string) error {
	s.starting.Lock()
	defer s.starting.Unlock()
	s.mu.Lock()
	p, end, shown, inTerminal := s.proc, s.tr.End(itemID), s.tr.Shows(itemID), s.terminal != nil
	s.mu.Unlock()
	if inTerminal {
		// It would be where omp goes on after the terminal UI.
		return errInTerminal
	}
	if end == "" {
		return &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Message not found"}
	}
	if shown {
		return nil
	}
	if p == nil {
		s.showBranch(itemID, end)
		return nil
	}
	p.gate.Lock()
	defer p.gate.Unlock()
	if p.session != s {
		return errMoved
	}
	p.flushDelta()
	if _, err := p.navigate(ctx, end); err != nil {
		return err
	}
	s.showBranch(itemID, end)
	if err := p.syncEntries(ctx, end); err != nil {
		return rpcError(err)
	}
	p.verify(protocol.MoveReasonCommand)
	return nil
}

func (s *Session) showBranch(itemID, end string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tr.Select(end)
	page := s.tr.PageFrom(itemID, pageSize)
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeReset, Page: &page})
	s.publishState()
}
