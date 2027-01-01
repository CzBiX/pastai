package hub

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/store"
	"pastai/internal/supervisor"
)

const (
	// markType is a frame the client puts between those of omp, to know which
	// part of the output was handled.
	markType = "pastai_mark"
	// markEvery bounds the output a restarted daemon handles again.
	markEvery = 64 << 10
)

var (
	readyFrame = []byte(`{"type":"ready"`)
	chunkFrame = []byte(`{"type":"rpc_chunk"`)
)

// client is the RPC connection to an omp process, which can be older than the
// daemon: then the connection goes on where the last daemon saved its state.
type client struct {
	*omprpc.Client
	process *supervisor.Process
	// ready is omp's first frame, which later connections need too, and begin the
	// position after it.
	ready []byte
	begin int64

	// prefix keeps answers to an earlier daemon apart from those to this one.
	prefix string
	calls  atomic.Uint64

	// frames goes to the SDK. mu orders what is written to it.
	mu     sync.Mutex
	frames *io.PipeWriter
	offset int64
	marked int64
	// partial: the last line was a piece of a frame, which nothing may interrupt.
	partial bool
	// due: a mark was asked for in the middle of a frame.
	due bool

	// written is closed with the first command.
	written chan struct{}
	once    sync.Once
}

// connect speaks to a new process, or to a running one whose ready frame is known.
func connect(ctx context.Context, process *supervisor.Process, ready []byte) (*client, error) {
	r, w := io.Pipe()
	c := &client{
		process: process, ready: ready, begin: process.Offset, prefix: store.RandomID() + "_",
		frames: w, offset: process.Offset, marked: process.Offset, written: make(chan struct{}),
	}
	go c.relay()
	rpc, err := omprpc.NewClient(ctx, r, input{c})
	// An omp that only knows the first protocol version was sent nothing.
	c.release()
	if err != nil {
		return nil, err
	}
	c.Client = rpc
	c.Transport = c
	return c, nil
}

// Call implements omprpc.Transport.
func (c *client) Call(ctx context.Context, command string, params any, timeout time.Duration) (json.RawMessage, error) {
	// The SDK's Prompt asks for no deadline of its own; a prompt may wait on a
	// model, such as /compact, so it keeps the long bound.
	if command == "prompt" && timeout <= 0 {
		timeout = longCall
	}
	id := c.prefix + strconv.FormatUint(c.calls.Add(1), 10)
	return c.Client.Call(omprpc.WithRequestID(ctx, id), command, params, timeout)
}

// input is what the SDK writes to.
type input struct{ c *client }

func (in input) Write(p []byte) (int, error) {
	defer in.c.release()
	return in.c.process.Write(p)
}

func (in input) Close() error {
	in.c.release()
	return in.c.process.Close()
}

func (c *client) release() { c.once.Do(func() { close(c.written) }) }

// relay passes the output on by lines and puts marks between them.
func (c *client) relay() {
	defer c.frames.Close()
	if c.ready != nil {
		_, _ = c.frames.Write(c.ready)
		// The SDK refuses pieces of frames until it has asked for them, and an
		// earlier daemon already did.
		<-c.written
	}
	r := bufio.NewReaderSize(c.process, 64<<10)
	for {
		line, err := r.ReadBytes('\n')
		if err != nil {
			return
		}
		c.mu.Lock()
		c.offset += int64(len(line))
		if c.ready == nil && bytes.HasPrefix(line, readyFrame) {
			c.ready, c.begin = line, c.offset
		}
		_, _ = c.frames.Write(line)
		c.partial = bytes.HasPrefix(line, chunkFrame)
		if c.due || c.offset-c.marked >= markEvery {
			c.putMark()
		}
		c.mu.Unlock()
	}
}

// mark asks for a mark behind the output so far. The state is saved when the
// mark is handled.
func (c *client) mark() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.putMark()
}

func (c *client) putMark() {
	if c.due = c.partial; c.due {
		return
	}
	c.marked = c.offset
	_, _ = fmt.Fprintf(c.frames, `{"type":"%s","offset":%d}`+"\n", markType, c.offset)
}

// markOffset reads the position of a mark.
func markOffset(raw json.RawMessage) int64 {
	var mark struct {
		Offset int64 `json:"offset"`
	}
	_ = json.Unmarshal(raw, &mark)
	return mark.Offset
}
