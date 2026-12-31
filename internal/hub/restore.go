package hub

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/supervisor"
)

const (
	// restoreWait is how long the daemon waits for processes before it serves
	// clients. Those that take longer show up later.
	restoreWait = 5 * time.Second
	// saveWait is how long to wait for the state to be saved.
	saveWait = time.Second
)

// saved is what the next daemon must know about a process and cannot ask omp. The
// supervisor keeps it, with the output that came since.
type saved struct {
	Ready     json.RawMessage `json:"ready"`
	SessionID string          `json:"sessionId"`
	Cwd       string          `json:"cwd"`

	Working  bool                    `json:"working"`
	Settled  bool                    `json:"settled"`
	Activity string                  `json:"activity"`
	Retry    *protocol.Retry         `json:"retry"`
	Live     *protocol.Live          `json:"live"`
	LiveDone bool                    `json:"liveDone"`
	Tools    []*protocol.ToolRun     `json:"tools"`
	Shells   map[string]omp.ShellRun `json:"shells"`
	Requests []*protocol.Request     `json:"requests"`
	// UserShells can be ahead of the transcript.
	UserShells []*shell           `json:"userShells"`
	Btw        *protocol.BtwTopic `json:"btw"`
	Agents     []*agent           `json:"agents"`

	Intent     string      `json:"intent"`
	IntentCall string      `json:"intentCall"`
	Running    [][2]string `json:"running"`
	Waiting    string      `json:"waiting"`
	Async      bool        `json:"async"`

	Titles         bool           `json:"titles"`
	Titled         bool           `json:"titled"`
	Titling        int64          `json:"titling"`
	Failure        string         `json:"failure"`
	Wakes          *wakes         `json:"wakes"`
	Rate           float64        `json:"rate"`
	Jobs           []protocol.Job `json:"jobs"`
	PredictLater   bool           `json:"predictLater"`
	PredictedAfter string         `json:"predictedAfter"`

	ToolLate map[string]omprpc.ToolExecutionUpdateEvent `json:"toolLate"`

	Model    *protocol.SetModelParams `json:"model,omitempty"`
	Thinking string                   `json:"thinking,omitempty"`
}

// save hands the supervisor the state after the output up to offset. Callers hold
// gate, or are before run.
func (p *proc) save(offset int64) {
	p.flushDelta()
	p.flushBtw()
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.proc != p {
		return
	}
	state := saved{
		Ready: p.client.ready, SessionID: s.id, Cwd: s.tr.Meta.Cwd,
		Working: s.working, Settled: p.settled, Activity: s.activity, Retry: s.retry, Live: s.live, LiveDone: s.liveDone,
		Tools: s.tools, Shells: s.shells, Requests: s.requests, UserShells: s.userShells, Btw: s.btw, Agents: s.agents,
		Intent: s.intents.text, IntentCall: s.intents.call, Waiting: s.intents.waiting, Async: s.intents.async,
		Titles: p.titles, Titled: p.titled, Titling: p.titling.Load(), Failure: p.failure,
		Wakes: p.wakes, Rate: p.rate, Jobs: p.jobs, PredictLater: p.predictLater, PredictedAfter: p.predictedAfter,
		ToolLate: p.toolLate, Model: s.model, Thinking: s.thinking,
	}
	for _, r := range s.intents.running {
		state.Running = append(state.Running, [2]string{r.call, r.text})
	}
	data, err := json.Marshal(state)
	if err != nil {
		p.hub.cfg.Log.Error("save the state of a process", "session", s.id, "err", err)
		return
	}
	p.client.process.Save(offset, data)
	select {
	case p.saved <- struct{}{}:
	default:
	}
}

// load puts the saved state back, before the output that followed it is handled.
// The transcript is already ahead of it.
func (p *proc) load(state saved) {
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	s.working, s.activity, s.retry = state.Working, state.Activity, state.Retry
	s.model, s.thinking = state.Model, state.Thinking
	if state.Live != nil && !s.recorded(state.Live.Time) {
		s.live, s.liveDone = state.Live, state.LiveDone
	}
	s.tools = slices.DeleteFunc(state.Tools, func(tool *protocol.ToolRun) bool { return s.tr.Result(tool.ToolCallID) != nil })
	s.shells, s.requests, s.btw = state.Shells, state.Requests, state.Btw
	s.userShells = slices.DeleteFunc(state.UserShells, s.shellRecorded)
	s.intents = intents{text: state.Intent, call: state.IntentCall, waiting: state.Waiting, async: state.Async}
	for _, r := range state.Running {
		s.intents.running = append(s.intents.running, runningIntent{r[0], r[1]})
	}
	if state.Agents != nil {
		s.agents = state.Agents
	}
	p.settled = state.Settled
	p.titles, p.titled, p.failure = state.Titles, state.Titled, state.Failure
	p.titling.Store(state.Titling)
	p.wakes, p.rate, p.jobs = state.Wakes, state.Rate, state.Jobs
	p.predictLater, p.predictedAfter = state.PredictLater, state.PredictedAfter
	if state.ToolLate != nil {
		p.toolLate = state.ToolLate
	}
	s.publishState()
	s.publishRate()
	s.publishJobs()
}

// restore takes over the processes that outlived the last daemon.
func (h *Hub) restore() {
	var group sync.WaitGroup
	for _, process := range h.cfg.Processes.Held() {
		if process.PTY {
			continue
		}
		group.Go(func() {
			if err := h.resume(process); err != nil {
				h.cfg.Log.Error("take over an omp process, it is stopped", "err", err)
				_ = process.Close()
			}
		})
	}
	done := make(chan struct{})
	go func() {
		group.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(restoreWait):
		h.cfg.Log.Warn("some omp processes do not answer yet")
	}
}

func (h *Hub) resume(process *supervisor.Process) error {
	ctx, cancel := context.WithTimeout(h.ctx, startTimeout)
	defer cancel()
	var state saved
	if err := json.Unmarshal(process.State, &state); err != nil {
		return err
	}
	client, err := connect(ctx, process, append(state.Ready, '\n'))
	if err != nil {
		return err
	}
	p := newProc(h, client)
	// An earlier version did not ask for them.
	if err := p.watchAgents(ctx); err != nil {
		return err
	}
	now, err := p.getState(ctx)
	if err != nil {
		return err
	}
	path := now.SessionFile
	if _, err := os.Stat(path); err != nil {
		// omp writes it with the first message.
		path = ""
	}
	s := h.adopt(now.SessionID, path, state.Cwd)
	s.starting.Lock()
	defer s.starting.Unlock()
	s.mu.Lock()
	s.load()
	s.mu.Unlock()
	p.session = s
	if err := p.bind(ctx, ""); err != nil {
		return err
	}
	// Otherwise the process has moved on, and the state is that of the session it left.
	if now.SessionID == state.SessionID {
		p.load(state)
	}
	go p.run()
	// Clients should see what became of the session meanwhile, not what was saved.
	p.checkpoint()
	return nil
}

// release saves the state for the next daemon, to which the process is left.
func (p *proc) release() {
	p.checkpoint()
	p.stopping.Store(true)
}

// checkpoint waits until the output so far is handled and the state after it saved.
func (p *proc) checkpoint() {
	select {
	case <-p.saved:
	default:
	}
	p.client.mark()
	select {
	case <-p.saved:
	case <-p.finished:
	case <-time.After(saveWait):
		// A command holds the frames up. They are handled later, or by the next daemon.
	}
}
