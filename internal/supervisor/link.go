// Package supervisor keeps omp processes and terminals running while the daemon
// that drives them restarts. The supervisor starts the processes and the daemon, and passes
// bytes between them over a link.
//
// A supervisor goes on running when the daemon is replaced by a newer version, so
// it knows nothing about what it passes on.
package supervisor

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

// linkVersion changes when a daemon could not work with an older supervisor.
const linkVersion = 2

// Operations of the link. The body of a message is raw bytes.
const (
	// To the daemon: opHello comes first, then opHeld for each process kept from
	// the last daemon, with its saved state.
	opHello = "hello"
	opHeld  = "held"
	opData  = "data"
	// opExit says that a process is gone; the body is the end of its stderr.
	opExit = "exit"
	// opForeground asks which job of a terminal is in the foreground, and answers.
	opForeground = "foreground"

	// To the supervisor.
	opStart = "start"
	opWrite = "write"
	opStop  = "stop"
	opSave  = "save"
	// opResize changes the size of a terminal.
	opResize = "resize"
	// opReady says that the daemon serves clients; the body is an Info.
	opReady = "ready"
)

type message struct {
	Op string `json:"op"`
	// ID names the process.
	ID string `json:"id,omitempty"`
	// Offset is a position in the output of the process.
	Offset  int64 `json:"offset,omitempty"`
	Version int   `json:"version,omitempty"`
	// Held is how many opHeld messages follow.
	Held int   `json:"held,omitempty"`
	Spec *Spec `json:"spec,omitempty"`
	// PTY: the held process runs in a terminal. End is the position after all its
	// output so far.
	PTY  bool  `json:"pty,omitempty"`
	End  int64 `json:"end,omitempty"`
	Size *Size `json:"size,omitempty"`
	Exit *Exit `json:"exit,omitempty"`
	// Group is a process group, 0 for that of the process itself.
	Group int `json:"group,omitempty"`

	body []byte
}

// Spec is a process to start.
type Spec struct {
	Path string   `json:"path"`
	Args []string `json:"args"`
	Dir  string   `json:"dir"`
	Env  []string `json:"env"`
	// PTY runs it in a terminal of this size, which stands for all its files.
	PTY *Size `json:"pty,omitempty"`
}

// Size is that of a terminal, in characters.
type Size struct {
	Cols uint16 `json:"cols"`
	Rows uint16 `json:"rows"`
}

// Exit is how a process ended.
type Exit struct {
	// Code is -1 when it did not start or a signal ended it.
	Code   int    `json:"code"`
	Signal string `json:"signal,omitempty"`
}

// link carries messages both ways. Sending never blocks.
type link struct {
	conn io.ReadWriteCloser
	r    *bufio.Reader
	out  *queue[message]
	sent chan struct{}
}

func newLink(conn io.ReadWriteCloser) *link {
	l := &link{conn: conn, r: bufio.NewReaderSize(conn, 64<<10), out: newQueue[message](), sent: make(chan struct{})}
	go l.write()
	return l
}

func (l *link) write() {
	defer close(l.sent)
	w := bufio.NewWriterSize(l.conn, 64<<10)
	for {
		batch, ok := l.out.take()
		if !ok {
			return
		}
		for _, m := range batch {
			head, err := json.Marshal(m)
			if err == nil {
				var sizes [8]byte
				binary.BigEndian.PutUint32(sizes[:], uint32(len(head)))
				binary.BigEndian.PutUint32(sizes[4:], uint32(len(m.body)))
				_, _ = w.Write(sizes[:])
				_, _ = w.Write(head)
				_, err = w.Write(m.body)
			}
			if err != nil {
				// The reader notices that the other side is gone.
				l.out.close()
				return
			}
		}
		if w.Flush() != nil {
			l.out.close()
			return
		}
	}
}

func (l *link) read() (message, error) {
	var m message
	var sizes [8]byte
	if _, err := io.ReadFull(l.r, sizes[:]); err != nil {
		return m, err
	}
	head := make([]byte, binary.BigEndian.Uint32(sizes[:]))
	if _, err := io.ReadFull(l.r, head); err != nil {
		return m, err
	}
	if err := json.Unmarshal(head, &m); err != nil {
		return m, errors.New("the supervisor and the daemon do not understand each other")
	}
	m.body = make([]byte, binary.BigEndian.Uint32(sizes[4:]))
	_, err := io.ReadFull(l.r, m.body)
	return m, err
}

// close sends what is queued, then hangs up.
func (l *link) close() {
	l.out.close()
	<-l.sent
	_ = l.conn.Close()
}

// queue is unbounded, so that a slow receiver holds up nobody else.
type queue[T any] struct {
	mu     sync.Mutex
	wake   *sync.Cond
	items  []T
	closed bool
}

func newQueue[T any]() *queue[T] {
	q := &queue[T]{}
	q.wake = sync.NewCond(&q.mu)
	return q
}

// put adds an item; a closed queue drops it.
func (q *queue[T]) put(item T) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.closed {
		q.items = append(q.items, item)
		q.wake.Signal()
	}
}

// take waits for items and returns all of them, or false once the queue is
// closed and empty.
func (q *queue[T]) take() ([]T, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for len(q.items) == 0 && !q.closed {
		q.wake.Wait()
	}
	items := q.items
	q.items = nil
	return items, len(items) > 0
}

func (q *queue[T]) close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.closed = true
	q.wake.Broadcast()
}
