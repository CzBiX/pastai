package supervisor

import (
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	// exitGrace is how long a process may take to exit by itself: omp still writes
	// the session then.
	exitGrace = 5 * time.Second
	// grace bounds the other steps of ending a process.
	grace = time.Second
)

// Keeper owns the processes. It serves one daemon at a time, and keeps what a
// process wrote until the daemon has saved a state that includes it.
type Keeper struct {
	// serving is held while a daemon is connected.
	serving sync.Mutex

	mu        sync.Mutex
	link      *link
	processes map[string]*process
	closed    bool
}

type process struct {
	id     string
	cmd    *exec.Cmd
	in     *queue[[]byte]
	stderr *tail
	// hungUp: its stdin is closed.
	hungUp chan struct{}
	// exited: the process itself ended. gone: so did its group, and nothing more
	// is read from it.
	exited, gone chan struct{}
	stopping     sync.Once

	// Guarded by Keeper.mu.
	stopped bool
	// state is what the daemon saved, nil before the first time; it covers the
	// output before offset. output is what came since.
	state  []byte
	offset int64
	output [][]byte
}

func NewKeeper() *Keeper { return &Keeper{processes: map[string]*process{}} }

// Connect serves a daemon in this process.
func (k *Keeper) Connect() (*Client, error) {
	here, there := net.Pipe()
	go k.serve(here, func([]byte) {})
	return connect(there)
}

// Count is the number of processes.
func (k *Keeper) Count() int {
	k.mu.Lock()
	defer k.mu.Unlock()
	return len(k.processes)
}

// Close ends every process.
func (k *Keeper) Close() {
	k.mu.Lock()
	k.closed = true
	var group sync.WaitGroup
	for _, p := range k.processes {
		p.stopped = true
		group.Go(func() { k.stop(p) })
	}
	k.mu.Unlock()
	group.Wait()
}

// serve works for the daemon at the other end of conn until it hangs up.
func (k *Keeper) serve(conn io.ReadWriteCloser, ready func(info []byte)) {
	k.serving.Lock()
	defer k.serving.Unlock()
	l := newLink(conn)
	defer l.close()

	k.mu.Lock()
	var held []*process
	for _, p := range k.processes {
		switch {
		case p.stopped:
		case p.state == nil:
			// The last daemon went away while it started this one.
			p.stopped = true
			go k.stop(p)
		default:
			held = append(held, p)
		}
	}
	l.out.put(message{Op: opHello, Version: linkVersion, Held: len(held)})
	for _, p := range held {
		l.out.put(message{Op: opHeld, ID: p.id, Offset: p.offset, body: p.state})
	}
	for _, p := range held {
		for _, data := range p.output {
			l.out.put(message{Op: opData, ID: p.id, body: data})
		}
	}
	k.link = l
	k.mu.Unlock()

	for {
		m, err := l.read()
		if err != nil {
			break
		}
		if m.Op == opReady {
			ready(m.body)
			continue
		}
		k.handle(m)
	}
	k.mu.Lock()
	k.link = nil
	k.mu.Unlock()
}

func (k *Keeper) handle(m message) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if m.Op == opStart {
		if err := k.start(m.ID, m.Spec); err != nil {
			k.send(message{Op: opExit, ID: m.ID, body: []byte(err.Error())})
		}
		return
	}
	p := k.processes[m.ID]
	if p == nil {
		// It ended meanwhile.
		return
	}
	switch m.Op {
	case opWrite:
		p.in.put(m.body)
	case opStop:
		p.stopped = true
		go k.stop(p)
	case opSave:
		p.save(m.Offset, m.body)
	}
}

// send reaches the daemon, if there is one. Callers hold mu.
func (k *Keeper) send(m message) {
	if k.link != nil {
		k.link.out.put(m)
	}
}

// save replaces the state and drops the output it covers. Callers hold Keeper.mu.
func (p *process) save(offset int64, state []byte) {
	p.state = state
	drop := 0
	for drop < len(p.output) && p.offset+int64(len(p.output[drop])) <= offset {
		p.offset += int64(len(p.output[drop]))
		p.output[drop] = nil
		drop++
	}
	p.output = p.output[drop:]
	if rest := offset - p.offset; rest > 0 && len(p.output) > 0 {
		p.output[0] = p.output[0][rest:]
		p.offset = offset
	}
}

// start runs a process in its own group, so that ending it reaches the commands
// of its tools. Callers hold mu.
func (k *Keeper) start(id string, spec *Spec) error {
	if k.closed {
		return errors.New("the supervisor is shutting down")
	}
	stdin, in, err := os.Pipe()
	if err != nil {
		return err
	}
	defer stdin.Close()
	out, stdout, err := os.Pipe()
	if err != nil {
		in.Close()
		return err
	}
	defer stdout.Close()
	p := &process{id: id, in: newQueue[[]byte](), stderr: &tail{}, hungUp: make(chan struct{}), exited: make(chan struct{}), gone: make(chan struct{})}
	p.cmd = exec.Command(spec.Path, spec.Args...)
	p.cmd.Dir, p.cmd.Env = spec.Dir, spec.Env
	p.cmd.Stdin, p.cmd.Stdout, p.cmd.Stderr = stdin, stdout, p.stderr
	p.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// A child that outlives it can hold stderr open.
	p.cmd.WaitDelay = grace
	if err := p.cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return err
	}
	k.processes[id] = p

	go func() {
		defer close(p.hungUp)
		defer in.Close()
		for {
			batch, ok := p.in.take()
			if !ok {
				return
			}
			for _, data := range batch {
				// It fails when the process is gone, which is noticed below.
				_, _ = in.Write(data)
			}
		}
	}()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		buffer := make([]byte, 64<<10)
		for {
			n, err := out.Read(buffer)
			if n > 0 {
				k.output(p, append([]byte(nil), buffer[:n]...))
			}
			if err != nil {
				return
			}
		}
	}()
	go func() {
		_ = p.cmd.Wait()
		close(p.exited)
		p.in.close()
		p.endGroup()
		select {
		case <-drained:
		case <-time.After(grace):
		}
		out.Close()
		<-drained
		k.finish(p)
	}()
	return nil
}

func (k *Keeper) output(p *process, data []byte) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.processes[p.id] == p {
		p.output = append(p.output, data)
		k.send(message{Op: opData, ID: p.id, body: data})
	}
}

func (k *Keeper) finish(p *process) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.processes[p.id] == p {
		delete(k.processes, p.id)
		k.send(message{Op: opExit, ID: p.id, body: []byte(p.stderr.String())})
		close(p.gone)
	}
}

// stop ends a process and waits until it is gone.
func (k *Keeper) stop(p *process) {
	p.stopping.Do(func() {
		p.in.close()
		// omp loses a session that is still at its first reply unless it sees the end
		// of its input before the signal. A process that does not read can block that.
		select {
		case <-p.hungUp:
		case <-time.After(grace):
		}
		p.signal(syscall.SIGTERM)
		select {
		case <-p.exited:
		case <-time.After(exitGrace):
			p.signal(syscall.SIGKILL)
			select {
			case <-p.exited:
			case <-time.After(grace):
				// Stuck in the kernel; nobody should wait for it.
				k.finish(p)
			}
		}
	})
	<-p.gone
}

// endGroup ends what the process left running in its group.
func (p *process) endGroup() {
	if !p.signal(syscall.SIGTERM) {
		return
	}
	for deadline := time.Now().Add(grace); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if !p.signal(0) {
			return
		}
	}
	p.signal(syscall.SIGKILL)
}

// signal reports whether anything of the group is left.
func (p *process) signal(signal syscall.Signal) bool {
	return !errors.Is(syscall.Kill(-p.cmd.Process.Pid, signal), syscall.ESRCH)
}

// tail keeps the end of what is written to it.
type tail struct {
	mu   sync.Mutex
	data []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.data = append(t.data, p...)
	if len(t.data) > 2048 {
		t.data = t.data[len(t.data)-2048:]
	}
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.data))
}
