package terminal

import (
	"cmp"
	"encoding/json"
	"slices"
	"sync"
	"time"

	"pastai/internal/protocol"
	"pastai/internal/supervisor"
)

const (
	// scrollback is how much output is kept to show it again.
	scrollback = 512 << 10
	// saveEvery bounds the output that the supervisor keeps beyond that.
	saveEvery = 64 << 10
	readSize  = 64 << 10

	// answerWithin is how long after a query it still makes sense to answer it.
	// Later the program has given up, and another one would read the answer.
	answerWithin = 3 * time.Second
	// batchFor gathers output that counts as of the same time.
	batchFor = 500 * time.Millisecond
)

// Terminal is a program in a terminal. Its output is kept in a ring, from which
// every Viewer reads at its own speed.
type Terminal struct {
	ID, Cwd string
	// Session is the omp session whose terminal UI is the program, if any.
	Session string
	// Commit: the program is omp commit, for the repository at Cwd.
	Commit bool

	manager   *Manager
	process   *supervisor.Process
	name      string
	createdAt int64
	ended     chan struct{}

	// mu is taken last, after the locks of the manager and of a connection.
	mu    sync.Mutex
	title string
	size  supervisor.Size
	exit  *protocol.TerminalExit
	ring  ring
	// lost is the state after what fell out of the ring, last the one after all.
	lost, last tracker
	// saved is the start of the ring when the state was saved.
	saved int64
	// seen is the end of the output whose queries are not to be answered (again):
	// some viewer or an earlier daemon got it, or it is too old.
	seen int64
	// recent says when the output of the last answerWithin came.
	recent []batch
	// viewers: the last one chose the size, and answers queries.
	viewers []*Viewer
}

// batch is output that came at about the same time, up to where the next one starts.
type batch struct {
	start int64
	at    time.Time
}

// saved is what the next daemon must know. The supervisor keeps it, with the
// output since the start of the ring.
type saved struct {
	ID        string          `json:"id"`
	Cwd       string          `json:"cwd"`
	Name      string          `json:"name"`
	Title     string          `json:"title"`
	CreatedAt int64           `json:"createdAt"`
	Session   string          `json:"session,omitempty"`
	Commit    bool            `json:"commit,omitempty"`
	Size      supervisor.Size `json:"size"`
	Lost      tracker         `json:"lost"`
}

func newTerminal(m *Manager, process *supervisor.Process, state saved) *Terminal {
	t := &Terminal{
		ID: state.ID, Cwd: state.Cwd, Session: state.Session, Commit: state.Commit, manager: m, process: process,
		name: state.Name, createdAt: state.CreatedAt, ended: make(chan struct{}),
		title: state.Title, size: state.Size, lost: state.Lost, last: state.Lost.clone(),
		ring:  ring{size: scrollback, start: process.Offset, end: process.Offset},
		saved: process.Offset, seen: process.End,
	}
	t.last.title = func(title string) { t.title = title }
	return t
}

// Ended is closed when the program has ended.
func (t *Terminal) Ended() <-chan struct{} { return t.ended }

// Exit is how the program ended, nil while it runs.
func (t *Terminal) Exit() *protocol.TerminalExit {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.exit
}

// Title is the title the program set, empty before it did.
func (t *Terminal) Title() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.title
}

// Age is how long ago it was opened.
func (t *Terminal) Age() time.Duration { return time.Since(time.UnixMilli(t.createdAt)) }

// Publish tells the clients what the terminal is now.
func (t *Terminal) Publish() { t.manager.publish() }

// Describe is what clients see of it in the list.
func (t *Terminal) Describe() protocol.Terminal {
	t.mu.Lock()
	defer t.mu.Unlock()
	title := cmp.Or(t.title, t.name)
	if t.Session != "" {
		// Clients name it after the session. omp's own title moves while it works.
		title = t.name
	}
	return protocol.Terminal{
		ID: t.ID, Cwd: t.Cwd, Title: title, CreatedAt: t.createdAt, SessionID: t.Session, Commit: t.Commit,
		Cols: int(t.size.Cols), Rows: int(t.size.Rows), Exit: t.exit,
	}
}

// run reads the output until the program ends, or the daemon.
func (t *Terminal) run() {
	buffer := make([]byte, readSize)
	for {
		n, err := t.process.Read(buffer)
		if n > 0 && t.output(buffer[:n]) && t.Session == "" {
			t.manager.publishSoon()
		}
		if err != nil {
			break
		}
	}
	exit := t.process.Exit()
	if exit == nil {
		// The next daemon goes on with it.
		return
	}
	t.mu.Lock()
	t.exit = &protocol.TerminalExit{Code: exit.Code, Signal: exit.Signal, Error: t.process.Stderr()}
	t.mu.Unlock()
	close(t.ended)
	if t.Session == "" {
		t.manager.publish()
	}
}

// output adds to the ring and reports whether the title changed.
func (t *Terminal) output(p []byte) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	title := t.title
	now := time.Now()
	t.forget(now)
	if last := len(t.recent) - 1; last < 0 || now.Sub(t.recent[last].at) >= batchFor {
		t.recent = append(t.recent, batch{t.ring.end, now})
	}
	t.ring.write(p, t.lost.feed)
	t.last.feed(p)
	if t.ring.start-t.saved >= saveEvery {
		t.save()
	}
	for _, v := range t.viewers {
		v.wake()
	}
	return t.title != title
}

// forget counts output as seen that nobody can answer in time. Callers hold mu.
func (t *Terminal) forget(now time.Time) {
	for len(t.recent) > 0 && now.Sub(t.recent[0].at) > answerWithin {
		t.recent = t.recent[1:]
		end := t.ring.end
		if len(t.recent) > 0 {
			end = t.recent[0].start
		}
		t.seen = max(t.seen, end)
	}
}

// save lets the supervisor drop the output before the ring. Callers hold mu.
func (t *Terminal) save() {
	t.saved = t.ring.start
	state, err := json.Marshal(saved{
		ID: t.ID, Cwd: t.Cwd, Name: t.name, Title: t.title, CreatedAt: t.createdAt, Session: t.Session, Commit: t.Commit, Size: t.size, Lost: t.lost,
	})
	if err != nil {
		t.manager.cfg.Log.Error("save the state of a terminal", "terminal", t.ID, "err", err)
		return
	}
	t.process.Save(t.saved, state)
}

// Write sends input to the program. It does not wait for it to be read.
func (t *Terminal) Write(p []byte) { _, _ = t.process.Write(p) }

// Viewer is one place that shows a terminal.
type Viewer struct {
	terminal *Terminal
	wake     func()

	// Guarded by terminal.mu. position is the next output to show, before the ring
	// when it has to start over. ahead goes before that.
	position int64
	ahead    []byte
}

// Attach starts to show the terminal. wake is called when there is more to show;
// it must not block.
func (t *Terminal) Attach(wake func()) *Viewer {
	t.mu.Lock()
	defer t.mu.Unlock()
	v := &Viewer{terminal: t, wake: wake, position: -1}
	// Another one decides on the size until this one does.
	t.viewers = slices.Insert(t.viewers, 0, v)
	return v
}

func (v *Viewer) Detach() {
	t := v.terminal
	t.mu.Lock()
	defer t.mu.Unlock()
	t.viewers = slices.DeleteFunc(t.viewers, func(other *Viewer) bool { return other == v })
}

// Step is what a viewer does next.
type Step struct {
	// Reset: it fell behind the output kept, or shows the terminal for the first
	// time. The data that follows starts over, and the queries in the first Replay
	// bytes of it were answered before.
	Reset  bool
	Replay int
	// Data to show, after room for a header.
	Data []byte
}

// Next returns what to show next, with at most limit bytes of data. It is false
// when there is nothing yet.
func (v *Viewer) Next(header, limit int) (Step, bool) {
	t := v.terminal
	t.mu.Lock()
	defer t.mu.Unlock()
	if v.position < t.ring.start {
		if t.ring.end < t.process.End {
			// The output from before a restart is still coming in.
			return Step{}, false
		}
		t.forget(time.Now())
		v.ahead, v.position = t.replay()
		return Step{Reset: true, Replay: len(v.ahead) + int(max(0, t.seen-v.position))}, true
	}
	next := v.ahead
	if len(next) > 0 {
		next = next[:min(limit, len(next))]
		v.ahead = v.ahead[len(next):]
	} else if v.position < t.ring.end {
		next = t.ring.peek(v.position, limit)
		v.position += int64(len(next))
		t.seen = max(t.seen, v.position)
	} else {
		return Step{}, false
	}
	data := make([]byte, header+len(next))
	copy(data[header:], next)
	return Step{Data: data}, true
}

// replay returns what brings a terminal into the state of the first position in the
// ring that is not within a character or a sequence. Callers hold mu.
func (t *Terminal) replay() (state []byte, from int64) {
	at := t.lost.clone()
	from = t.ring.start
	for from < t.ring.end {
		next := t.ring.peek(from, 1)
		if at.Phase == ground && next[0]&0xc0 != 0x80 {
			break
		}
		at.feed(next)
		from++
	}
	return at.restore(), from
}

// Resize sets the size of the terminal to that of a viewer, which decides on it
// from now on.
func (v *Viewer) Resize(size supervisor.Size) {
	t := v.terminal
	t.mu.Lock()
	if i := slices.Index(t.viewers, v); i >= 0 {
		t.viewers = append(slices.Delete(t.viewers, i, i+1), v)
	}
	changed := t.size != size && t.exit == nil
	if changed {
		t.size = size
		t.process.Resize(size)
		t.save()
	}
	t.mu.Unlock()
	if changed {
		t.manager.publish()
	}
}

// Answer sends what a viewer answers to a query of the program. Every viewer does,
// but the program wants one answer.
func (v *Viewer) Answer(p []byte) {
	t := v.terminal
	t.mu.Lock()
	chosen := len(t.viewers) > 0 && t.viewers[len(t.viewers)-1] == v
	t.mu.Unlock()
	if chosen {
		t.Write(p)
	}
}
