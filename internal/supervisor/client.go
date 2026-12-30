package supervisor

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"slices"
	"sync"
	"syscall"
	"time"
)

// Client is the daemon's side of the link.
type Client struct {
	link *link
	done chan struct{}

	mu        sync.Mutex
	processes map[string]*Process
	held      []*Process
	closed    bool
}

// Process is a process of the supervisor. Its output is read, and its input
// written, like those of a child; Close ends it.
type Process struct {
	client *Client
	id     string
	out    *queue[[]byte]
	unread [][]byte
	stderr string
	exit   *Exit
	// asking is held while a question waits for its answer in foreground.
	asking     sync.Mutex
	foreground chan int

	// State is what an earlier daemon saved, nil for a new process. It covers the
	// output before Offset, where reading starts.
	State  []byte
	Offset int64
	// PTY: it runs in a terminal.
	PTY bool
	// End is where the output of this daemon's time starts.
	End int64
}

// Info is what a daemon says about itself.
type Info struct {
	Version string `json:"version"`
	URL     string `json:"url"`
	// Others are further addresses. They are apart from URL because a supervisor
	// from before there could be several knows only that.
	Others []string `json:"others,omitempty"`
}

// files is a link over the two pipes a daemon inherits.
type files struct{ in, out *os.File }

func (f files) Read(p []byte) (int, error)  { return f.in.Read(p) }
func (f files) Write(p []byte) (int, error) { return f.out.Write(p) }
func (f files) Close() error                { return errors.Join(f.in.Close(), f.out.Close()) }

// Inherited connects a daemon to the supervisor that started it.
func Inherited() (*Client, error) {
	open := func(fd int, name string) *os.File {
		// Processes the daemon starts must not hold the link open.
		syscall.CloseOnExec(fd)
		// Close can only interrupt a read of a file the runtime polls.
		_ = syscall.SetNonblock(fd, true)
		return os.NewFile(uintptr(fd), name)
	}
	in, out := open(3, "supervisor-in"), open(4, "supervisor-out")
	if in == nil || out == nil {
		return nil, errors.New("not started by a supervisor")
	}
	return connect(files{in, out})
}

func connect(conn io.ReadWriteCloser) (*Client, error) {
	c := &Client{link: newLink(conn), done: make(chan struct{}), processes: map[string]*Process{}}
	hello, err := c.link.read()
	if err != nil {
		return nil, fmt.Errorf("connect to the supervisor: %w", err)
	}
	if hello.Op != opHello || hello.Version != linkVersion {
		return nil, errors.New("the running supervisor is of another version; run pastai daemon stop, then pastai daemon start")
	}
	for range hello.Held {
		m, err := c.link.read()
		if err != nil {
			return nil, fmt.Errorf("connect to the supervisor: %w", err)
		}
		p := c.process(m.ID)
		p.State, p.Offset, p.PTY, p.End = m.body, m.Offset, m.PTY, m.End
		c.held = append(c.held, p)
	}
	go c.read()
	return c, nil
}

func (c *Client) process(id string) *Process {
	p := &Process{client: c, id: id, out: newQueue[[]byte](), foreground: make(chan int, 1)}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		p.out.close()
	} else {
		c.processes[id] = p
	}
	return p
}

func (c *Client) read() {
	defer close(c.done)
	for {
		m, err := c.link.read()
		if err != nil {
			break
		}
		c.mu.Lock()
		p := c.processes[m.ID]
		if m.Op == opExit {
			delete(c.processes, m.ID)
		}
		c.mu.Unlock()
		if p == nil {
			continue
		}
		switch m.Op {
		case opData:
			p.out.put(m.body)
		case opExit:
			p.stderr, p.exit = string(m.body), m.Exit
			p.out.close()
		case opForeground:
			select {
			case p.foreground <- m.Group:
			default:
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	for p := range maps.Values(c.processes) {
		p.out.close()
	}
}

// Done is closed when the supervisor is gone.
func (c *Client) Done() <-chan struct{} { return c.done }

// Close leaves the processes running for the next daemon.
func (c *Client) Close() {
	c.link.close()
	<-c.done
}

// Ready says that the daemon serves clients.
func (c *Client) Ready(info Info) {
	body, _ := json.Marshal(info)
	c.link.out.put(message{Op: opReady, body: body})
}

// Held returns the processes kept from the last daemon.
func (c *Client) Held() []*Process { return slices.Clone(c.held) }

// Start starts a process. When that fails, its output ends and Stderr says why.
func (c *Client) Start(spec Spec) *Process {
	p := c.process(rand.Text())
	p.PTY = spec.PTY != nil
	c.link.out.put(message{Op: opStart, ID: p.id, Spec: &spec})
	return p
}

func (p *Process) Read(buffer []byte) (int, error) {
	for len(p.unread) == 0 {
		batch, ok := p.out.take()
		if !ok {
			return 0, io.EOF
		}
		p.unread = batch
	}
	n := copy(buffer, p.unread[0])
	if p.unread[0] = p.unread[0][n:]; len(p.unread[0]) == 0 {
		p.unread = p.unread[1:]
	}
	return n, nil
}

// Write reaches the process whole or not at all, even if the daemon crashes.
func (p *Process) Write(data []byte) (int, error) {
	select {
	case <-p.client.done:
		return 0, io.ErrClosedPipe
	default:
	}
	p.client.link.out.put(message{Op: opWrite, ID: p.id, body: bytes.Clone(data)})
	return len(data), nil
}

// Close ends the process; its output ends once it is gone.
func (p *Process) Close() error {
	p.client.link.out.put(message{Op: opStop, ID: p.id})
	return nil
}

// Save gives the next daemon a state to go on from. It covers the output before
// offset, which is not delivered again.
func (p *Process) Save(offset int64, state []byte) {
	p.client.link.out.put(message{Op: opSave, ID: p.id, Offset: offset, body: state})
}

// Stderr is the end of what the process wrote there, once its output has ended.
func (p *Process) Stderr() string { return p.stderr }

// Exit is how the process ended, once its output has. It is nil when the output
// ended because the supervisor is gone or the client closed.
func (p *Process) Exit() *Exit { return p.exit }

// Resize changes the size of its terminal.
func (p *Process) Resize(size Size) {
	p.client.link.out.put(message{Op: opResize, ID: p.id, Size: &size})
}

// Foreground is the process group in the foreground of its terminal, 0 when that
// is its own or it does not answer.
func (p *Process) Foreground() int {
	p.asking.Lock()
	defer p.asking.Unlock()
	select {
	case <-p.foreground:
		// Came too late for the last question.
	default:
	}
	p.client.link.out.put(message{Op: opForeground, ID: p.id})
	select {
	case group := <-p.foreground:
		return group
	case <-p.client.done:
	case <-time.After(grace):
	}
	return 0
}
