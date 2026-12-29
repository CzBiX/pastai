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

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

const (
	// exitGrace is how long a process may take to exit by itself: omp still writes
	// the session then.
	exitGrace = 5 * time.Second
	// grace bounds the other steps of ending a process.
	grace = time.Second
	// maxUnsaved is how much output of a terminal waits for a state that covers it.
	// A program that writes more is blocked until then, as by a slow terminal. It
	// must exceed what the daemon leaves unsaved to get it again.
	maxUnsaved = 2 << 20
	// smallOutput of a terminal is kept together with what follows.
	smallOutput = 4 << 10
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
	// pty is the controlling side of its terminal, nil without one.
	pty *os.File
	// hungUp: its stdin is closed, or its terminal.
	hungUp chan struct{}
	// resume wakes the reader of a terminal after a save.
	resume chan struct{}
	// exited: the process itself ended. gone: so did its group, and nothing more
	// is read from it.
	exited, gone chan struct{}
	// status is how it ended, once exited is closed; nil when that is not known.
	status    *syscall.WaitStatus
	stopping  sync.Once
	hangingUp sync.Once

	// Guarded by Keeper.mu.
	stopped bool
	// state is what the daemon saved, nil before the first time; it covers the
	// output before offset. output is what came since, unsaved bytes.
	state   []byte
	offset  int64
	output  [][]byte
	unsaved int
}

func NewKeeper() *Keeper { return &Keeper{processes: map[string]*process{}} }

// Connect serves a daemon in this process.
func (k *Keeper) Connect() (*Client, error) {
	here, there := net.Pipe()
	go k.serve(here, func([]byte) {})
	return connect(there)
}

// Count is the number of omp processes and of terminals.
func (k *Keeper) Count() (omp, terminals int) {
	k.mu.Lock()
	defer k.mu.Unlock()
	for _, p := range k.processes {
		if p.pty != nil {
			terminals++
		} else {
			omp++
		}
	}
	return omp, terminals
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
		l.out.put(message{Op: opHeld, ID: p.id, Offset: p.offset, PTY: p.pty != nil, End: p.offset + int64(p.unsaved), body: p.state})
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
			k.send(message{Op: opExit, ID: m.ID, Exit: &Exit{Code: -1}, body: []byte(err.Error())})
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
	case opResize:
		if p.pty != nil && m.Size != nil {
			_ = pty.Setsize(p.pty, &pty.Winsize{Cols: m.Size.Cols, Rows: m.Size.Rows})
		}
	case opForeground:
		k.send(message{Op: opForeground, ID: p.id, Group: p.foreground()})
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
	before := p.offset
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
	p.unsaved -= int(p.offset - before)
	select {
	case p.resume <- struct{}{}:
	default:
	}
}

// start runs a process. Callers hold mu.
func (k *Keeper) start(id string, spec *Spec) error {
	if k.closed {
		return errors.New("the supervisor is shutting down")
	}
	p := &process{
		id: id, in: newQueue[[]byte](), stderr: &tail{},
		hungUp: make(chan struct{}), resume: make(chan struct{}, 1), exited: make(chan struct{}), gone: make(chan struct{}),
	}
	p.cmd = exec.Command(spec.Path, spec.Args...)
	p.cmd.Dir, p.cmd.Env = spec.Dir, spec.Env
	var in, out *os.File
	var err error
	if spec.PTY != nil {
		p.pty, err = p.startTerminal(*spec.PTY)
		in, out = p.pty, p.pty
	} else {
		in, out, err = p.startPipes()
	}
	if err != nil {
		return err
	}
	k.processes[id] = p

	go func() {
		if p.pty == nil {
			defer close(p.hungUp)
			defer in.Close()
		}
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
			// On Linux a terminal without a process left gives EIO.
			if err != nil {
				return
			}
			for p.pty != nil && k.full(p) {
				select {
				case <-p.resume:
				case <-p.hungUp:
					return
				}
			}
		}
	}()
	go func() {
		p.wait()
		close(p.exited)
		p.in.close()
		endGroup(p.cmd.Process.Pid)
		select {
		case <-drained:
		case <-time.After(grace):
		}
		if p.pty != nil {
			p.hangUp()
		} else {
			out.Close()
		}
		<-drained
		k.finish(p)
	}()
	return nil
}

// startPipes starts it in its own group, so that ending it reaches the commands of
// its tools. It returns the other ends of its stdin and stdout.
func (p *process) startPipes() (in, out *os.File, err error) {
	stdin, in, err := os.Pipe()
	if err != nil {
		return nil, nil, err
	}
	defer stdin.Close()
	out, stdout, err := os.Pipe()
	if err != nil {
		in.Close()
		return nil, nil, err
	}
	defer stdout.Close()
	p.cmd.Stdin, p.cmd.Stdout, p.cmd.Stderr = stdin, stdout, p.stderr
	p.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// A child that outlives it can hold stderr open.
	p.cmd.WaitDelay = grace
	if err := p.cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return nil, nil, err
	}
	return in, out, nil
}

// startTerminal starts it in its own session, with a new terminal as the
// controlling one, and returns the other side of that.
func (p *process) startTerminal(size Size) (*os.File, error) {
	opened, tty, err := pty.Open()
	if err != nil {
		return nil, err
	}
	defer tty.Close()
	defer opened.Close()
	if err := pty.Setsize(opened, &pty.Winsize{Cols: size.Cols, Rows: size.Rows}); err != nil {
		return nil, err
	}
	master, err := pollable(opened)
	if err != nil {
		return nil, err
	}
	p.cmd.Stdin, p.cmd.Stdout, p.cmd.Stderr = tty, tty, tty
	p.cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := p.cmd.Start(); err != nil {
		master.Close()
		return nil, err
	}
	return master, nil
}

// wait returns once the process ended. One that leads a terminal has no shell that
// could continue it: when it stops, by its own suspend key or from outside, it goes
// on at once.
func (p *process) wait() {
	if p.pty == nil {
		_ = p.cmd.Wait()
		if status, ok := p.cmd.ProcessState.Sys().(syscall.WaitStatus); ok {
			p.status = &status
		}
		return
	}
	// Its files are all the terminal, so there is nothing else that cmd.Wait does.
	for {
		var status syscall.WaitStatus
		_, err := syscall.Wait4(p.cmd.Process.Pid, &status, syscall.WUNTRACED, nil)
		switch {
		case errors.Is(err, syscall.EINTR):
		case err != nil:
			return
		case status.Exited() || status.Signaled():
			p.status = &status
			return
		default:
			// Not status.Stopped(), which on macOS is false for SIGSTOP.
			signalGroup(p.cmd.Process.Pid, syscall.SIGCONT)
		}
	}
}

// pollable returns a copy of file whose reads and writes Close interrupts: on
// macOS pty.Open gives one that would stay open, and not hang up, until they end.
func pollable(file *os.File) (*os.File, error) {
	conn, err := file.SyscallConn()
	if err != nil {
		return nil, err
	}
	fd := -1
	if controlErr := conn.Control(func(from uintptr) {
		fd, err = unix.FcntlInt(from, unix.F_DUPFD_CLOEXEC, 0)
	}); controlErr != nil {
		return nil, controlErr
	}
	if err != nil {
		return nil, err
	}
	if err := syscall.SetNonblock(fd, true); err != nil {
		_ = syscall.Close(fd)
		return nil, err
	}
	return os.NewFile(uintptr(fd), "pty"), nil
}

// hangUp closes the terminal: the kernel sends SIGHUP to the process, and once
// that ended to the job in the foreground.
func (p *process) hangUp() {
	p.hangingUp.Do(func() {
		close(p.hungUp)
		_ = p.pty.Close()
	})
}

// foreground is the process group in the foreground of the terminal, 0 when that
// is the one of the process itself or unknown.
func (p *process) foreground() int {
	if p.pty == nil {
		return 0
	}
	conn, err := p.pty.SyscallConn()
	if err != nil {
		return 0
	}
	group := 0
	_ = conn.Control(func(fd uintptr) { group, _ = unix.IoctlGetInt(int(fd), unix.TIOCGPGRP) })
	if group == p.cmd.Process.Pid || group < 0 {
		return 0
	}
	return group
}

// full reports whether too much output waits for a save.
func (k *Keeper) full(p *process) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	return p.unsaved > maxUnsaved
}

func (k *Keeper) output(p *process, data []byte) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.processes[p.id] == p {
		p.unsaved += len(data)
		if last := len(p.output) - 1; p.pty != nil && last >= 0 && len(p.output[last]) < smallOutput {
			// What was typed comes back by the character.
			p.output[last] = append(p.output[last], data...)
		} else {
			p.output = append(p.output, data)
		}
		k.send(message{Op: opData, ID: p.id, body: data})
	}
}

func (k *Keeper) finish(p *process) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.processes[p.id] == p {
		delete(k.processes, p.id)
		k.send(message{Op: opExit, ID: p.id, Exit: p.exit(), body: []byte(p.stderr.String())})
		close(p.gone)
	}
}

// exit is how the process ended.
func (p *process) exit() *Exit {
	select {
	case <-p.exited:
	default:
		return &Exit{Code: -1}
	}
	if p.status == nil {
		return &Exit{Code: -1}
	}
	// ExitStatus is -1 after a signal.
	exit := &Exit{Code: p.status.ExitStatus()}
	if p.status.Signaled() {
		exit.Signal = p.status.Signal().String()
	}
	return exit
}

// stop ends a process and waits until it is gone.
func (k *Keeper) stop(p *process) {
	p.stopping.Do(func() {
		if p.pty != nil {
			job := p.foreground()
			p.in.close()
			p.hangUp()
			// What is stopped would not notice.
			signalGroup(p.cmd.Process.Pid, syscall.SIGCONT)
			if job != 0 {
				signalGroup(job, syscall.SIGCONT)
			}
			k.await(p)
			if job != 0 {
				// It has its own group, and can ignore the hangup.
				endGroup(job)
			}
			return
		}
		p.in.close()
		// omp loses a session that is still at its first reply unless it sees the end
		// of its input before the signal. A process that does not read can block that.
		select {
		case <-p.hungUp:
		case <-time.After(grace):
		}
		signalGroup(p.cmd.Process.Pid, syscall.SIGTERM)
		k.await(p)
	})
	<-p.gone
}

// await waits for a process that was told to end, and kills it when it does not.
func (k *Keeper) await(p *process) {
	select {
	case <-p.exited:
	case <-time.After(exitGrace):
		signalGroup(p.cmd.Process.Pid, syscall.SIGKILL)
		select {
		case <-p.exited:
		case <-time.After(grace):
			// Stuck in the kernel; nobody should wait for it.
			k.finish(p)
		}
	}
}

// endGroup ends what is left running in a process group.
func endGroup(group int) {
	if !signalGroup(group, syscall.SIGTERM) {
		return
	}
	signalGroup(group, syscall.SIGCONT)
	for deadline := time.Now().Add(grace); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if !signalGroup(group, 0) {
			return
		}
	}
	signalGroup(group, syscall.SIGKILL)
}

// signalGroup reports whether anything of the group is left.
func signalGroup(group int, signal syscall.Signal) bool {
	return !errors.Is(syscall.Kill(-group, signal), syscall.ESRCH)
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
