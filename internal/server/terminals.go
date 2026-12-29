package server

import (
	"context"
	"encoding/binary"
	"slices"

	"pastai/internal/protocol"
	"pastai/internal/terminal"
)

// inOrder are the requests handled before the next message is read, so none may
// wait: a terminal is resized and detached in the order the client asked for.
var inOrder = map[string]bool{
	"terminals.watch": true, "terminal.attach": true, "terminal.detach": true, "terminal.resize": true,
}

func (c *conn) createTerminal(p protocol.TerminalCreateParams) (any, error) {
	cwd, err := c.server.cfg.Hub.Dir(p.Cwd)
	if err != nil {
		return nil, err
	}
	t, err := c.server.cfg.Terminals.Create(terminal.Options{Cwd: cwd, Cols: p.Cols, Rows: p.Rows})
	if err != nil {
		return nil, err
	}
	return t.Describe(), nil
}

// commit runs omp commit in a terminal: it can ask before it splits the changes.
func (c *conn) commit(ctx context.Context, p protocol.TerminalCreateParams) (any, error) {
	root, err := c.server.cfg.Git.Root(ctx, p.Cwd)
	if err != nil {
		return nil, err
	}
	t, err := c.server.cfg.Hub.Commit(root, p.Cols, p.Rows)
	if err != nil {
		return nil, err
	}
	return t.Describe(), nil
}

// attach streams a terminal under the id of the request.
func (c *conn) attach(id int64, terminalID string) {
	t, err := c.server.cfg.Terminals.Get(terminalID)
	if err != nil {
		c.fail(id, err)
		return
	}
	c.detach(terminalID)
	c.reply(id, t.Describe())
	s := &stream{id: uint32(id), terminal: t, viewer: t.Attach(c.signal)}
	c.mu.Lock()
	c.streams = append(c.streams, s)
	c.mu.Unlock()
	c.signal()
}

func (c *conn) detach(terminalID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.streams = slices.DeleteFunc(c.streams, func(s *stream) bool {
		if s.terminal.ID != terminalID {
			return false
		}
		s.viewer.Detach()
		return true
	})
}

func (c *conn) detachAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, s := range c.streams {
		s.viewer.Detach()
	}
	c.streams = nil
}

func (c *conn) resize(p protocol.TerminalResizeParams) error {
	size, err := terminal.Size(p.Cols, p.Rows)
	if err != nil {
		return err
	}
	c.mu.Lock()
	i := slices.IndexFunc(c.streams, func(s *stream) bool { return s.terminal.ID == p.TerminalID })
	var viewer *terminal.Viewer
	if i >= 0 {
		viewer = c.streams[i].viewer
	}
	c.mu.Unlock()
	if viewer == nil {
		return &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "This terminal is not shown here"}
	}
	viewer.Resize(size)
	return nil
}

// output returns the next frame of a terminal, nil when there is none or the
// client is still busy with what it got. Callers hold mu.
func (c *conn) output() []byte {
	for i, s := range c.streams {
		room := protocol.TerminalWindow - s.unshown
		if room <= 0 {
			continue
		}
		step, ok := s.viewer.Next(5, min(room, protocol.ChunkSize))
		if !ok {
			continue
		}
		c.streams = append(slices.Delete(c.streams, i, i+1), s)
		frame := step.Data
		if step.Reset {
			frame = binary.BigEndian.AppendUint32(make([]byte, 5, 9), uint32(step.Replay))
			frame[0] = protocol.BinaryTerminalReset
		} else {
			frame[0] = protocol.BinaryTerminalOutput
			s.unshown += len(frame) - 5
		}
		binary.BigEndian.PutUint32(frame[1:], s.id)
		return frame
	}
	return nil
}
