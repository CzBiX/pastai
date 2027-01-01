package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/supervisor"
)

const (
	startTimeout = 60 * time.Second
	// deltaInterval batches streamed text.
	deltaInterval = 40 * time.Millisecond
	toolInterval  = 150 * time.Millisecond
	toolTail      = 8 * 1024
	titleTimeout  = 45 * time.Second
)

// proc is one omp process. Its frames are handled by run, one at a time under
// gate; a command that switches sessions holds gate until it knows where the
// process went, so no frame is shown in the wrong session.
type proc struct {
	hub      *Hub
	client   *client
	stopping atomic.Bool
	// extended: omp is known to have loaded the extension.
	extended atomic.Bool
	finished chan struct{}
	// saved gets a value when the supervisor was given the state.
	saved chan struct{}

	gate sync.Mutex
	// session changes only under gate.
	session *Session
	// delta is streamed text not published yet.
	delta      strings.Builder
	deltaIndex int
	// btwDelta is text of the side question btwTopic not published yet.
	btwDelta strings.Builder
	btwTopic string
	// titles: the thoughts being streamed are titles of what the model works on.
	titles     bool
	toolSentAt map[string]time.Time
	// toolLate is progress that came too soon after what was sent, by tool call.
	toolLate map[string]omprpc.ToolExecutionUpdateEvent
	// agentsLate are the subagents with progress not published yet.
	agentsLate map[string]bool

	// Guarded by session.mu.
	settled  bool
	activeAt time.Time
	// failure of the last compaction, until its command output repeats it.
	failure string

	// titling is until when (Unix ms) a title is being generated; an interrupted
	// generation reports nothing.
	titling atomic.Int64
	// titled: the first reply already asked for a title.
	titled bool

	// Guarded by session.mu.
	// wakes is what a paused run waits for, once the extension reported it.
	wakes *wakes
	// rate is the generation speed the extension reported last.
	rate float64
	// jobs are the background jobs the extension listed last.
	jobs []protocol.Job
	// predictLater: a prediction was asked for before the session settled.
	predictLater bool
	// predictedAfter is the reply the last prediction was asked for.
	predictedAfter string
}

func (h *Hub) spawn(ctx context.Context, cwd string, args ...string) (*proc, error) {
	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		return nil, errors.New("the daemon is shutting down")
	}
	args = append([]string{"--mode", "rpc-ui"}, args...)
	if h.extension != "" {
		args = append(args, "--extension", h.extension)
	}
	ctx, cancel := context.WithTimeout(ctx, startTimeout)
	defer cancel()
	process := h.cfg.Processes.Start(supervisor.Spec{Path: h.cfg.Omp, Args: args, Dir: cwd, Env: h.cfg.Env})
	client, err := connect(ctx, process, nil)
	if err != nil {
		if text := process.Stderr(); text != "" {
			return nil, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "omp failed to start: " + text}
		}
		return nil, err
	}
	// omp's SDK marks messageUpdates clientOmit, so this stays raw.
	if _, err := client.Call(ctx, "set_event_filter", map[string]any{"events": nil, "messageUpdates": "delta"}, 0); err != nil {
		client.Close()
		return nil, rpcError(err)
	}
	p := newProc(h, client)
	if err := p.watchAgents(ctx); err != nil {
		client.Close()
		return nil, rpcError(err)
	}
	return p, nil
}

func newProc(h *Hub, client *client) *proc {
	return &proc{
		hub: h, client: client, finished: make(chan struct{}), saved: make(chan struct{}, 1),
		toolSentAt: map[string]time.Time{}, toolLate: map[string]omprpc.ToolExecutionUpdateEvent{},
		agentsLate: map[string]bool{}, settled: true, activeAt: time.Now(),
	}
}

func (p *proc) getState(ctx context.Context) (rpcState, error) {
	state, err := p.client.GetState(ctx)
	if err != nil {
		return rpcState{}, err
	}
	return rpcStateFrom(state), nil
}

func (p *proc) getEntries(ctx context.Context, since string) ([]json.RawMessage, string, error) {
	command := omprpc.GetEntriesCommand{}
	if since != "" {
		command.Since = &since
	}
	result, err := p.client.GetEntries(ctx, command)
	if err != nil {
		return nil, "", err
	}
	entries := make([]json.RawMessage, 0, len(result.Entries))
	for _, entry := range result.Entries {
		raw, err := json.Marshal(entry)
		if err != nil {
			return nil, "", err
		}
		entries = append(entries, raw)
	}
	leaf := ""
	if result.LeafID != nil {
		leaf = *result.LeafID
	}
	return entries, leaf, nil
}

// navigate moves omp to the branch that ends at an entry. A user message is
// left out, and its text returned.
func (p *proc) navigate(ctx context.Context, end string) (*string, error) {
	result, err := p.client.NavigateTree(ctx, omprpc.NavigateTreeCommand{EntryID: end})
	if err != nil {
		return nil, rpcError(err)
	}
	if result.Cancelled {
		return nil, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "An omp extension prevented switching branches"}
	}
	return result.EditorText, nil
}

// bind connects the process to p.session: state and transcript come from it now.
// For picked see syncEntries.
func (p *proc) bind(ctx context.Context, picked string) error {
	state, err := p.getState(ctx)
	if err != nil {
		return err
	}
	s := p.session
	if state.SessionID != s.id {
		return errors.New("omp opened a different session: " + state.SessionID)
	}
	s.mu.Lock()
	s.proc, s.held, s.rpc = p, false, state
	s.working = state.IsStreaming
	p.settled, p.activeAt = state.IsSettled, time.Now()
	if state.SessionFile != "" {
		s.path = state.SessionFile
	}
	s.mu.Unlock()
	err = p.syncEntries(ctx, picked)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.proc = nil
		return err
	}
	s.loadAgents()
	s.publishState()
	s.publishRate()
	s.publishJobs()
	return nil
}

// syncEntries fetches new transcript entries and shows them. picked is the end of
// the branch the process was just moved to, if it was.
func (p *proc) syncEntries(ctx context.Context, picked string) error {
	s := p.session
	s.mu.Lock()
	since := s.tr.LastID()
	s.mu.Unlock()
	entries, leaf, err := p.getEntries(ctx, since)
	replaced := false
	if failure := new(omprpc.CommandError); errors.As(err, &failure) && failure.Code == "unknown_since" {
		entries, leaf, err = p.getEntries(ctx, "")
		replaced = true
	}
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var change omp.Change
	if replaced {
		s.tr.Replace(entries, leaf, picked)
		change.Reset = true
	} else {
		change = s.tr.Append(entries, leaf, picked)
	}
	s.publishChange(change)
	// The streamed copies give way to the entries that record them.
	for _, item := range change.Appended {
		if item.Kind == protocol.ItemKindToolResult {
			s.endTool(item.ToolCallID)
		}
	}
	if s.live != nil && s.liveDone && s.recorded(s.live.Time) {
		s.setLive(nil)
	}
	s.endShells(s.shellRecorded)
	return nil
}

// recorded reports whether the assistant message sent at time is in the transcript.
func (s *Session) recorded(time int64) bool {
	items := s.tr.Items()
	for _, item := range slices.Backward(items[max(0, len(items)-8):]) {
		if item.Kind == protocol.ItemKindAssistant && item.Time == time {
			return true
		}
	}
	return false
}

func (s *Session) endTool(id string) {
	at := slices.IndexFunc(s.tools, func(t *protocol.ToolRun) bool { return t.ToolCallID == id })
	if at < 0 {
		return
	}
	s.tools = slices.Delete(s.tools, at, at+1)
	delete(s.shells, id)
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeToolEnd, RequestID: id})
}

// run handles frames until the process ends.
func (p *proc) run() {
	defer close(p.finished)
	timer := time.NewTimer(deltaInterval)
	timer.Stop()
	late := time.NewTimer(toolInterval)
	if len(p.toolLate) == 0 {
		late.Stop()
	}
	agents := time.NewTicker(agentInterval)
	defer agents.Stop()
	for {
		select {
		case frame, ok := <-p.client.Frames():
			if !ok {
				p.ended()
				return
			}
			p.gate.Lock()
			waiting, held := p.streaming(), len(p.toolLate) > 0
			p.handle(frame)
			if !held && len(p.toolLate) > 0 {
				late.Reset(toolInterval)
			}
			if !waiting && p.streaming() {
				timer.Reset(deltaInterval)
			}
			p.gate.Unlock()
		case <-timer.C:
			p.gate.Lock()
			p.flushDelta()
			p.flushBtw()
			p.gate.Unlock()
		case <-agents.C:
			p.gate.Lock()
			p.flushAgents()
			p.gate.Unlock()
		case <-late.C:
			p.gate.Lock()
			updates := p.toolLate
			p.toolLate = map[string]omprpc.ToolExecutionUpdateEvent{}
			for _, update := range updates {
				p.toolOutput(update)
			}
			if len(p.toolLate) > 0 {
				late.Reset(toolInterval)
			}
			p.gate.Unlock()
		}
	}
}

func (p *proc) ended() {
	p.gate.Lock()
	defer p.gate.Unlock()
	// Reaps a process that ended by itself.
	_ = p.client.Close()
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.proc != p {
		return
	}
	if !p.stopping.Load() {
		p.hub.cfg.Log.Warn("omp process ended", "session", s.id, "err", p.client.Err())
		s.notice("error", "The omp process exited unexpectedly")
	}
	s.detach()
}

// busy marks the process as in use until the session settles.
func (p *proc) busy() {
	p.gate.Lock()
	defer p.gate.Unlock()
	s := p.session
	s.mu.Lock()
	p.settled, p.activeAt = false, time.Now()
	s.mu.Unlock()
}

// resync picks up what a command changed.
func (p *proc) resync() {
	p.gate.Lock()
	defer p.gate.Unlock()
	p.verify(protocol.MoveReasonCommand)
}

// switching runs a command that may move the process to another session and
// returns the session it ended up in.
func (p *proc) switching(ctx context.Context, command func() error) (string, error) {
	p.gate.Lock()
	defer p.gate.Unlock()
	p.flushDelta()
	err := command()
	// Even a failed command may have switched.
	p.verify(protocol.MoveReasonCommand)
	return p.session.id, err
}

// verify refreshes state and transcript, following the process when it moved to
// another session. Callers hold gate.
func (p *proc) verify(reason protocol.MoveReason) {
	ctx := p.hub.ctx
	state, err := p.getState(ctx)
	if err != nil {
		p.failed("get_state", err)
		return
	}
	old := p.session
	if state.SessionID != old.id {
		next := p.hub.adopt(state.SessionID, state.SessionFile, old.cwd())
		p.session, p.titled = next, false
		if err := p.bind(ctx, ""); err != nil {
			p.failed("bind", err)
		}
		old.mu.Lock()
		old.held = reason == protocol.MoveReasonTakenOver
		old.detach()
		moved := protocol.SessionEvent{Type: protocol.SessionEventTypeMoved, Reason: reason}
		// A process about to end only left its session.
		if !p.stopping.Load() {
			moved.NewSessionID = next.id
		}
		old.publish(moved)
		old.mu.Unlock()
		p.client.mark()
		p.hub.touch()
		return
	}
	if err := p.syncEntries(ctx, ""); err != nil {
		p.failed("get_entries", err)
	}
	old.mu.Lock()
	defer old.mu.Unlock()
	old.rpc = state
	if state.SessionFile != "" {
		old.path = state.SessionFile
	}
	p.settled = state.IsSettled
	// A run paused for background work goes on, though nothing streams.
	if !state.IsStreaming && (state.IsSettled || !old.intents.async) {
		old.working = false
	}
	old.publishState()
}

func (s *Session) cwd() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.tr.Meta.Cwd
}

func (p *proc) failed(what string, err error) {
	if !p.stopping.Load() && !errors.Is(err, omprpc.ErrClosed) && !errors.Is(err, context.Canceled) {
		p.hub.cfg.Log.Error("omp command failed", "command", what, "session", p.session.id, "err", err)
	}
}

// streaming reports whether streamed text waits to be published.
func (p *proc) streaming() bool { return p.delta.Len()+p.btwDelta.Len() > 0 }

func (p *proc) flushDelta() {
	if p.delta.Len() == 0 {
		return
	}
	text := p.delta.String()
	p.delta.Reset()
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.live == nil || p.deltaIndex >= len(s.live.Blocks) {
		return
	}
	block := &s.live.Blocks[p.deltaIndex]
	block.Text += text
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeDelta, Index: p.deltaIndex, Text: text})
	switch {
	case block.Type == protocol.BlockTypeThinking && p.titles:
		s.setIntent("", lastTitle(block.Text))
	case block.Type == protocol.BlockTypeTool && block.ToolCallID != "" && block.ToolCallID != s.intents.call:
		s.setIntent(block.ToolCallID, streamedIntent(block.Text))
	}
}

func (p *proc) addDelta(index int64, text string) {
	if p.delta.Len() > 0 && p.deltaIndex != int(index) {
		p.flushDelta()
	}
	p.deltaIndex = int(index)
	p.delta.WriteString(text)
}

// setBlock replaces one block of the streamed message.
func (p *proc) setBlock(index int64, block protocol.Block) {
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.live == nil || index < 0 || index > 10_000 {
		return
	}
	for int64(len(s.live.Blocks)) <= index {
		// Blocks without a visible form keep their place, so indexes match omp's.
		s.live.Blocks = append(s.live.Blocks, protocol.Block{Type: protocol.BlockTypeText})
	}
	s.live.Blocks[index] = block
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeBlock, Index: int(index), Block: &block})
	if block.ToolCallID != "" {
		s.setIntent(block.ToolCallID, block.Intent)
	}
}

// usageLimitFlag marks the error id of a used up quota: Flag.UsageLimit in omp's pi-ai/src/error/flags.ts.
const usageLimitFlag = 0x0008_0000

// handle applies one frame. Callers hold gate.
func (p *proc) handle(frame omprpc.RpcServerFrame) {
	s := p.session
	ctx := p.hub.ctx
	if update, ok := frame.Value.(omprpc.MessageUpdateEvent); ok {
		p.stream(update.AssistantMessageEvent.Value)
		return
	}
	if delta, ok := frame.Value.(omprpc.BtwDeltaEvent); ok {
		p.btwTopic = delta.RecordID
		p.btwDelta.WriteString(delta.Delta)
		return
	}
	p.flushDelta()
	switch v := frame.Value.(type) {
	case omprpc.AgentStartEvent:
		s.mu.Lock()
		s.working, s.activity, s.retry, s.intents = true, "", nil, intents{}
		p.settled, p.activeAt = false, time.Now()
		s.publishState()
		s.mu.Unlock()
	case omprpc.MessageStartEvent:
		if message, ok := v.Message.Value.(omprpc.AssistantMessage); ok {
			at := int64(message.Timestamp)
			s.mu.Lock()
			// An entry sync can run ahead of the frames.
			if !s.recorded(at) {
				id := ""
				if v.MessageID != nil {
					id = *v.MessageID
				}
				s.setLive(&protocol.Live{ID: id, Time: at, Blocks: []protocol.Block{}})
			}
			s.mu.Unlock()
		}
	case omprpc.MessageEndEvent:
		message, assistant := v.Message.Value.(omprpc.AssistantMessage)
		s.mu.Lock()
		s.liveDone = s.liveDone || assistant
		if assistant && isReply(message) && len(s.intents.running) == 0 {
			// The work the intent named is done, also when the turn goes on.
			s.intents = intents{}
			s.publishState()
		}
		s.mu.Unlock()
		p.sync(ctx)
		if assistant && !p.titled {
			p.titled = true
			p.autoTitle()
		}
	case omprpc.TurnEndEvent:
		p.sync(ctx)
		p.refresh(ctx)
	case omprpc.AgentEndEvent:
		p.sync(ctx)
		s.mu.Lock()
		if v.IsTerminal == nil || *v.IsTerminal {
			s.working = false
		}
		s.intents = intents{}
		if s.working && v.AwaitingAsyncWork != nil && *v.AwaitingAsyncWork {
			s.intents.async, s.intents.waiting = true, waitLine(p.wakes)
		}
		// Nothing streams between runs; an aborted message may have no entry.
		s.setLive(nil)
		s.publishState()
		s.mu.Unlock()
	case omprpc.PromptResultEvent:
		p.verify(protocol.MoveReasonCommand)
		p.autoTitle()
	case omprpc.SessionSettledEvent:
		p.verify(protocol.MoveReasonCommand)
		s = p.session
		s.mu.Lock()
		p.settled, p.activeAt = true, time.Now()
		if p.predictLater {
			p.predictLater = false
			p.predict()
		}
		s.working = false
		s.tools = nil
		s.publishState()
		s.mu.Unlock()
	case omprpc.AdvisorCatchupStartEvent:
		s.mu.Lock()
		s.intents.waiting = advisorLine(v.Advisors)
		s.publishState()
		s.mu.Unlock()
	case omprpc.AdvisorCatchupEndEvent:
		s.mu.Lock()
		s.intents.waiting = ""
		s.publishState()
		s.mu.Unlock()
	case omprpc.ToolExecutionStartEvent:
		s.mu.Lock()
		// The result of a call that returned at once can be known before this frame.
		if s.tr.Result(v.ToolCallID) == nil {
			tool := &protocol.ToolRun{ToolCallID: v.ToolCallID, ToolName: v.ToolName, StartedAt: time.Now().UnixMilli()}
			s.tools = append(s.tools, tool)
			s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeTool, Tool: tool})
			intent := ""
			if v.Intent != nil {
				intent = *v.Intent
			}
			s.intents.start(v.ToolCallID, omp.ToolBlock(v.ToolCallID, v.ToolName, intent, v.Args).Intent)
			s.publishState()
		}
		s.mu.Unlock()
	case omprpc.ToolExecutionUpdateEvent:
		p.toolOutput(v)
	case omprpc.ToolExecutionEndEvent:
		delete(p.toolSentAt, v.ToolCallID)
		delete(p.toolLate, v.ToolCallID)
		s.mu.Lock()
		s.intents.end(v.ToolCallID)
		s.publishState()
		s.mu.Unlock()
		// A top-level call ends with its result entry. A nested one has none.
		p.sync(ctx)
	case omprpc.ExtensionUiRequest:
		p.request(v.Value)
	case omprpc.SubagentLifecycleEvent:
		p.agentLifecycle(v.Payload)
	case omprpc.SubagentProgressEvent:
		p.agentProgress(v.Payload)
	case omprpc.QueueUpdateEvent:
		s.mu.Lock()
		s.rpc.QueuedMessages.Steering, s.rpc.QueuedMessages.FollowUp = v.Steering, v.FollowUp
		s.rpc.QueuedMessages.LiveSteered = int(v.LiveSteered)
		s.publishState()
		s.mu.Unlock()
	case omprpc.TodoUpdatedEvent, omprpc.TodoAutoClearEvent, omprpc.ModelChangedEvent, omprpc.ConfigUpdateEvent, omprpc.ThinkingLevelChangedEvent,
		omprpc.AdvisorYieldedEvent:
		p.refresh(ctx)
	case omprpc.SessionInfoUpdateEvent:
		s.mu.Lock()
		if v.SessionID == s.id && v.Title != nil {
			s.rpc.SessionName = *v.Title
			s.publishState()
		}
		s.mu.Unlock()
	case omprpc.BtwRecordEvent:
		p.btwRecord(v)
	case omprpc.CommandOutputEvent:
		if p.generating() && titleOutput(v.Text) {
			p.titling.Store(0)
			return
		}
		s.mu.Lock()
		// A failed compaction was reported by its own event.
		if p.failure == "" || !strings.Contains(v.Text, p.failure) {
			s.notice("info", v.Text)
		}
		p.failure = ""
		s.mu.Unlock()
	case omprpc.NoticeEvent:
		s.mu.Lock()
		s.notice(string(v.Level), v.Message)
		s.mu.Unlock()
		if v.Source != nil && *v.Source == "session-persistence" {
			p.verify(protocol.MoveReasonTakenOver)
		}
		// It failed or ran out of quota, which can be long after the turn.
		if v.Source != nil && *v.Source == "advisor" {
			p.refresh(ctx)
		}
	case omprpc.AutoCompactionStartEvent, omprpc.ManualCompactionStartEvent:
		s.setActivity("Compacting context")
	case omprpc.AutoCompactionEndEvent:
		p.compacted(ctx, v.ErrorMessage)
	case omprpc.ManualCompactionEndEvent:
		p.compacted(ctx, v.ErrorMessage)
	case omprpc.AutoRetryStartEvent:
		p.retrying(retryStart{Attempt: v.Attempt, MaxAttempts: v.MaxAttempts, DelayMs: float64(v.DelayMs), Error: v.ErrorMessage, ErrorID: v.ErrorID})
	case omprpc.AutoRetryEndEvent:
		s.mu.Lock()
		s.activity, s.retry = "", nil
		s.publishState()
		s.mu.Unlock()
	case omprpc.ExtensionError:
		p.hub.cfg.Log.Warn("omp extension error", "session", s.id, "error", v)
	case omprpc.RpcResponse:
		// A command that was acknowledged and failed later.
		if !v.Success && v.Error != nil {
			s.mu.Lock()
			s.notice("error", *v.Error)
			s.mu.Unlock()
		}
	case omprpc.UnknownNotification:
		if v.Type == markType {
			p.save(markOffset(v.Raw))
			return
		}
		if v.Type == "auto_retry_start" {
			// The SDK takes whole milliseconds only, and omp waits for fractions of them.
			var start retryStart
			if err := json.Unmarshal(v.Raw, &start); err == nil {
				p.retrying(start)
				return
			}
		}
		p.hub.cfg.Log.Warn("unknown omp frame", "type", v.Type, "err", v.Err)
	}
}

type retryStart struct {
	Attempt     int64   `json:"attempt"`
	MaxAttempts int64   `json:"maxAttempts"`
	DelayMs     float64 `json:"delayMs"`
	Error       string  `json:"errorMessage"`
	ErrorID     *int64  `json:"errorId"`
}

// retrying shows that omp waits to repeat a request.
func (p *proc) retrying(v retryStart) {
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	s.retry = &protocol.Retry{
		At: time.Now().UnixMilli() + int64(v.DelayMs), Attempt: int(v.Attempt), MaxAttempts: int(v.MaxAttempts),
		UsageLimit: v.ErrorID != nil && *v.ErrorID&usageLimitFlag != 0, Error: v.Error,
	}
	s.publishState()
}

func (p *proc) sync(ctx context.Context) {
	if err := p.syncEntries(ctx, ""); err != nil {
		p.failed("get_entries", err)
	}
}

// refresh updates the state without checking the session id.
func (p *proc) refresh(ctx context.Context) {
	state, err := p.getState(ctx)
	if err != nil {
		p.failed("get_state", err)
		return
	}
	s := p.session
	if state.SessionID != s.id {
		return
	}
	s.mu.Lock()
	s.rpc = state
	s.publishState()
	s.mu.Unlock()
}

// isReply: the message ends without calling a tool, and was not cut short.
func isReply(message omprpc.AssistantMessage) bool {
	return message.StopReason != omprpc.StopReasonAborted && message.StopReason != omprpc.StopReasonError &&
		!slices.ContainsFunc(message.Content, func(content omprpc.AssistantContent) bool {
			_, call := content.Value.(omprpc.ToolCall)
			return call
		})
}

// setIntent shows what the agent is doing, see intents.set. Callers hold mu.
func (s *Session) setIntent(call, text string) {
	if text != "" {
		s.intents.set(call, text)
		s.publishState()
	}
}

func (s *Session) setActivity(text string) {
	s.mu.Lock()
	s.activity = text
	s.publishState()
	s.mu.Unlock()
}

func (p *proc) compacted(ctx context.Context, failure *string) {
	p.session.setActivity("")
	if failure != nil && *failure != "" {
		p.session.mu.Lock()
		p.failure = *failure
		p.session.notice("warning", *failure)
		p.session.mu.Unlock()
	}
	p.sync(ctx)
	p.refresh(ctx)
}

// stream applies a delta-mode message update.
func (p *proc) stream(event omprpc.AssistantMessageEventVariant) {
	switch v := event.(type) {
	case omprpc.AssistantTextDeltaEvent:
		p.addDelta(v.ContentIndex, v.Delta)
		return
	case omprpc.AssistantThinkingDeltaEvent:
		p.addDelta(v.ContentIndex, v.Delta)
		return
	case omprpc.AssistantToolCallDeltaEvent:
		p.addDelta(v.ContentIndex, v.Delta)
		return
	}
	p.flushDelta()
	switch v := event.(type) {
	case omprpc.AssistantStartEvent:
		// The message starts over; its blocks follow again.
		s := p.session
		s.mu.Lock()
		if s.live != nil {
			s.setLive(&protocol.Live{ID: s.live.ID, Time: s.live.Time, Blocks: []protocol.Block{}})
		}
		s.mu.Unlock()
	case omprpc.AssistantTextStartEvent:
		p.setBlock(v.ContentIndex, protocol.Block{Type: protocol.BlockTypeText})
	case omprpc.AssistantTextEndEvent:
		p.setBlock(v.ContentIndex, protocol.Block{Type: protocol.BlockTypeText, Text: v.Content})
	case omprpc.AssistantThinkingStartEvent:
		var block struct {
			Titles bool `json:"titles"`
		}
		_ = json.Unmarshal(v.Extra["block"], &block)
		p.titles = block.Titles
		p.setBlock(v.ContentIndex, protocol.Block{Type: protocol.BlockTypeThinking})
	case omprpc.AssistantThinkingEndEvent:
		p.setBlock(v.ContentIndex, protocol.Block{Type: protocol.BlockTypeThinking, Text: v.Content})
	case omprpc.AssistantToolCallStartEvent:
		var block struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}
		_ = json.Unmarshal(v.Extra["block"], &block)
		p.setBlock(v.ContentIndex, protocol.Block{Type: protocol.BlockTypeTool, ToolCallID: block.ID, ToolName: block.Name})
	case omprpc.AssistantToolCallEndEvent:
		args, _ := json.Marshal(v.ToolCall.Arguments)
		intent := ""
		if v.ToolCall.Intent != nil {
			intent = *v.ToolCall.Intent
		}
		p.setBlock(v.ContentIndex, omp.ToolBlock(v.ToolCall.ID, v.ToolCall.Name, intent, args))
	}
}

// toolOutput shows the end of a running tool's output, how far a command is and
// what a wait is for, at a limited rate.
func (p *proc) toolOutput(v omprpc.ToolExecutionUpdateEvent) {
	if time.Since(p.toolSentAt[v.ToolCallID]) < toolInterval {
		p.toolLate[v.ToolCallID] = v
		return
	}
	delete(p.toolLate, v.ToolCallID)
	var partial struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
		Details json.RawMessage `json:"details"`
	}
	raw, _ := json.Marshal(v.PartialResult)
	if json.Unmarshal(raw, &partial) != nil {
		return
	}
	var text strings.Builder
	for _, block := range partial.Content {
		text.WriteString(block.Text)
	}
	out := text.String()
	if len(out) > toolTail {
		out = strings.ToValidUTF8(out[len(out)-toolTail:], "")
	}
	var run omp.ShellRun
	if v.ToolName == "bash" {
		run = omp.ParseShellRun(partial.Details)
	}
	var waitsFor []protocol.WaitedJob
	if v.ToolName == "wait" {
		waitsFor = omp.ParseWait(partial.Details)
	}
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	at := slices.IndexFunc(s.tools, func(t *protocol.ToolRun) bool { return t.ToolCallID == v.ToolCallID })
	if at < 0 {
		return
	}
	tool := s.tools[at]
	stepped := run.Trace != nil && !bytes.Equal(run.Trace, s.shells[v.ToolCallID].Trace)
	if tool.Text == out && !stepped && slices.Equal(tool.WaitsFor, waitsFor) {
		return
	}
	p.toolSentAt[v.ToolCallID] = time.Now()
	tool.Text, tool.WaitsFor = out, waitsFor
	if stepped {
		if s.shells == nil {
			s.shells = map[string]omp.ShellRun{}
		}
		s.shells[v.ToolCallID] = run
		tool.Step++
	}
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeTool, Tool: tool})
}

func deref[T any](v *T) T {
	if v == nil {
		var zero T
		return zero
	}
	return *v
}

// request shows a question of omp, or applies one that needs no answer.
func (p *proc) request(value omprpc.ExtensionUiRequestVariant) {
	s := p.session
	r := &protocol.Request{}
	var timeout *int64
	switch v := value.(type) {
	case omprpc.SelectUiRequest:
		r.ID, r.Kind, r.Title, timeout = v.ID, protocol.RequestKindSelect, v.Title, v.Timeout
		r.Approval, r.ToolCallID = deref(v.Approval), deref(v.ToolCallID)
		r.Initial, r.Marker = int(deref(v.InitialIndex)), string(deref(v.SelectionMarker))
		markable := int64(0)
		if r.Marker != "" {
			markable = int64(len(v.Options))
			if v.MarkableCount != nil {
				markable = *v.MarkableCount
			}
		}
		for i, label := range v.Options {
			option := protocol.RequestOption{
				Label: label, Marked: int64(i) < markable, Checked: slices.Contains(v.CheckedIndices, int64(i)),
			}
			if i < len(v.OptionDetails) {
				option.Description = deref(v.OptionDetails[i].Description)
			}
			r.Options = append(r.Options, option)
		}
		if v.PlanFilePath != nil {
			if plan, err := os.ReadFile(*v.PlanFilePath); err == nil {
				r.Plan = strings.ToValidUTF8(string(plan[:min(len(plan), maxPlanBytes)]), "")
			}
		}
	case omprpc.ConfirmUiRequest:
		r.ID, r.Kind, r.Title, r.Message, timeout = v.ID, protocol.RequestKindConfirm, v.Title, v.Message, v.Timeout
	case omprpc.InputUiRequest:
		r.ID, r.Kind, r.Title, timeout = v.ID, protocol.RequestKindInput, v.Title, v.Timeout
		r.Placeholder, r.Secret = deref(v.Placeholder), deref(v.Secret)
	case omprpc.EditorUiRequest:
		r.ID, r.Kind, r.Title, r.Prefill = v.ID, protocol.RequestKindEditor, v.Title, deref(v.Prefill)
	case omprpc.FormUiRequest:
		r.ID, r.Kind, r.HTML, timeout = v.ID, protocol.RequestKindForm, v.HTML, v.Timeout
	case omprpc.CancelUiRequest:
		s.mu.Lock()
		defer s.mu.Unlock()
		if at := slices.IndexFunc(s.requests, func(r *protocol.Request) bool { return r.ID == v.TargetID }); at >= 0 {
			s.removeRequest(at)
		}
		return
	case omprpc.NotifyUiRequest:
		level := "info"
		if v.NotifyType != nil {
			level = string(*v.NotifyType)
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.notice(level, v.Message)
		return
	case omprpc.OpenUrlUiRequest:
		s.mu.Lock()
		defer s.mu.Unlock()
		text := deref(v.Instructions)
		if text == "" {
			text = "omp wants to open a link"
		}
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeNotice, Notice: &protocol.Notice{Level: "info", Text: text, URL: v.URL}})
		return
	case omprpc.SetStatusUiRequest:
		if v.StatusKey == omp.WakesStatus {
			p.setWakes(deref(v.StatusText))
			return
		}
		if v.StatusKey == omp.RateStatus {
			p.setRate(deref(v.StatusText))
			return
		}
		if v.StatusKey == omp.JobsStatus {
			p.setJobs(deref(v.StatusText))
			return
		}
		if v.StatusKey == omp.ShellCommand {
			p.setShell(deref(v.StatusText))
			return
		}
		if v.StatusKey != omp.PredictCommand {
			return
		}
		if failure := deref(v.StatusText); failure != "" {
			p.hub.cfg.Log.Warn("predict the next message", "session", s.id, "err", failure)
		}
		p.sync(p.hub.ctx)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.publishState()
		return
	case omprpc.SetEditorTextUiRequest:
		s.mu.Lock()
		defer s.mu.Unlock()
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeEditorText, Text: v.Text})
		return
	default:
		// Widgets, status lines and terminal titles have no place here.
		return
	}
	if timeout != nil && *timeout > 0 {
		r.ExpiresAt = time.Now().UnixMilli() + *timeout
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.requests = append(s.requests, r)
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeRequest, Request: r})
	s.publishState()
}

// autoTitle asks omp for a title when the session has none and got a reply.
func (p *proc) autoTitle() {
	s := p.session
	s.mu.Lock()
	needed := s.rpc.SessionName == "" && s.tr.Meta.Title == "" && !p.generating() &&
		slices.ContainsFunc(s.tr.Items(), func(item *protocol.Item) bool {
			return item.Kind == protocol.ItemKindAssistant && len(item.Blocks) > 0 && item.StopReason != "aborted"
		})
	s.mu.Unlock()
	if needed {
		go func() {
			if err := p.generateTitle(p.hub.ctx, false); err != nil {
				p.failed("/rename", err)
			}
		}()
	}
}

// generateTitle runs a bare /rename: omp answers at once, then reports the title
// with session_info_update. Its command output is only shown when asked for.
func (p *proc) generateTitle(ctx context.Context, show bool) error {
	if !show {
		p.titling.Store(time.Now().Add(titleTimeout).UnixMilli())
	}
	_, err := p.client.Prompt(ctx, omprpc.PromptCommand{Message: "/rename"})
	if err != nil {
		p.titling.Store(0)
	}
	return err
}

func (p *proc) generating() bool { return time.Now().UnixMilli() < p.titling.Load() }

func titleOutput(text string) bool {
	for _, prefix := range []string{"Session renamed to ", "Could not generate a session title", "Session name not changed", "Rename failed"} {
		if strings.HasPrefix(text, prefix) {
			return true
		}
	}
	return false
}

// setWakes takes the extension's report of what the run waits for. It can come
// before the end of the loop that starts the wait.
func (p *proc) setWakes(text string) {
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	p.wakes = nil
	if text != "" {
		var sources wakes
		if err := json.Unmarshal([]byte(text), &sources); err != nil || sources.Error != "" {
			p.hub.cfg.Log.Warn("read what the run waits for", "session", s.id, "text", text)
			return
		}
		if s.rpc.PlanModeEnabled {
			// Messages of agents start no turn in plan mode.
			sources.Agents = nil
		}
		p.wakes = &sources
	}
	if s.intents.async && p.wakes != nil {
		s.intents.waiting = waitLine(p.wakes)
		s.publishState()
	}
}

// setRate takes the extension's report of the generation speed.
func (p *proc) setRate(text string) {
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	p.rate = 0
	if text != "" {
		rate, err := strconv.ParseFloat(text, 64)
		if err != nil {
			p.hub.cfg.Log.Warn("read the generation speed", "session", s.id, "text", text)
		}
		p.rate = rate
	}
	s.publishRate()
}

// predict asks omp for the user's next message, unless the last turn did not
// finish or was already asked about. Callers hold session.mu.
func (p *proc) predict() {
	s := p.session
	queue := s.rpc.QueuedMessages
	if p.hub.extension == "" || s.tr.Meta.Status != omp.StatusComplete || s.tr.Meta.Predictions != nil ||
		len(s.requests)+len(queue.Steering)+len(queue.FollowUp) > 0 {
		return
	}
	for _, item := range slices.Backward(s.tr.Items()) {
		// Notes of extensions and advisors may follow the reply.
		if item.Kind == protocol.ItemKindCustom {
			continue
		}
		if item.Kind != protocol.ItemKindAssistant || item.ID == p.predictedAfter {
			return
		}
		p.predictedAfter = item.ID
		go func() {
			if err := p.runExtension(p.hub.ctx, omp.PredictCommand, ""); err != nil {
				p.failed("/"+omp.PredictCommand, err)
			}
		}()
		return
	}
}
