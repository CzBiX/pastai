package server_test

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"

	"pastai/internal/protocol"
)

// shown is what a client got of a terminal since the last reset.
type shown struct {
	text   string
	replay int
	resets int
}

func (c *client) show(frame []byte) {
	c.t.Helper()
	id, data := binary.BigEndian.Uint32(frame[1:]), frame[5:]
	s := c.shown[id]
	if s == nil {
		s = &shown{}
		c.shown[id] = s
	}
	switch frame[0] {
	case protocol.BinaryTerminalReset:
		*s = shown{replay: int(binary.BigEndian.Uint32(data)), resets: s.resets + 1}
	case protocol.BinaryTerminalOutput:
		s.text += string(data)
		if !c.busy {
			c.sendBinary(protocol.BinaryTerminalAck, id, binary.BigEndian.AppendUint32(nil, uint32(len(data))))
		}
	default:
		c.t.Fatalf("binary frame of kind %d", frame[0])
	}
}

func (c *client) listed(data json.RawMessage) {
	c.t.Helper()
	var list protocol.TerminalList
	if err := json.Unmarshal(data, &list); err != nil {
		c.t.Fatal(err)
	}
	c.terminals = list.Terminals
}

func (c *client) sendBinary(kind byte, id uint32, data []byte) {
	c.t.Helper()
	frame := append(binary.BigEndian.AppendUint32([]byte{kind}, id), data...)
	if err := c.ws.Write(c.t.Context(), websocket.MessageBinary, frame); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) openTerminal(cwd string) protocol.Terminal {
	c.t.Helper()
	var created protocol.Terminal
	c.must("terminal.create", protocol.TerminalCreateParams{Cwd: cwd, Cols: 80, Rows: 24}, &created)
	return created
}

// attach returns the id of the stream.
func (c *client) attach(terminalID string) uint32 {
	c.t.Helper()
	c.must("terminal.attach", protocol.TerminalParams{TerminalID: terminalID}, nil)
	return uint32(c.nextID)
}

func (c *client) typeIn(id uint32, text string) {
	c.t.Helper()
	c.sendBinary(protocol.BinaryTerminalInput, id, []byte(text))
}

// until reads until a condition holds.
func (c *client) until(what string, done func() bool) {
	c.t.Helper()
	for !done() {
		if _, err := c.read(); err != nil {
			c.t.Fatalf("waiting for %s: %v; shown: %+v", what, err, c.shown)
		}
	}
}

func (c *client) waitOutput(id uint32, text string) {
	c.t.Helper()
	c.until(text, func() bool { return c.shown[id] != nil && strings.Contains(c.shown[id].text, text) })
}

func (c *client) resize(terminalID string, cols, rows int) {
	c.t.Helper()
	c.must("terminal.resize", protocol.TerminalResizeParams{TerminalID: terminalID, Cols: cols, Rows: rows}, nil)
}

func (c *client) closeTerminal(terminalID string, force bool) string {
	c.t.Helper()
	var result protocol.TerminalCloseResult
	c.must("terminal.close", protocol.TerminalCloseParams{TerminalID: terminalID, Force: force}, &result)
	return result.Running
}

func waitGone(t *testing.T, pid int) {
	t.Helper()
	for range 300 {
		if syscall.Kill(pid, 0) != nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("process %d still runs", pid)
}

func TestTerminal(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	if err := c.call("terminal.create", protocol.TerminalCreateParams{Cwd: h.cwd + "/none", Cols: 80, Rows: 24}, nil); err == nil {
		t.Fatal("opened in a directory that does not exist")
	}
	if err := c.call("terminal.create", protocol.TerminalCreateParams{Cwd: h.cwd}, nil); err == nil {
		t.Fatal("opened without a size")
	}
	created := c.openTerminal(h.cwd)
	// As omp names it.
	cwd := strings.TrimPrefix(h.cwd, "/private")
	if created.Title != "sh" || created.Cwd != cwd || created.Cols != 80 {
		t.Fatalf("created: %+v", created)
	}
	id := c.attach(created.ID)
	c.typeIn(id, "echo at:$PWD; echo size:$(stty size); echo term:$TERM\n")
	c.waitOutput(id, "at:"+cwd)
	c.waitOutput(id, "size:24 80")
	c.waitOutput(id, "term:xterm-256color")
	c.resize(created.ID, 100, 30)
	c.typeIn(id, "echo size:$(stty size)\n")
	c.waitOutput(id, "size:30 100")
	c.typeIn(id, "printf '\\033]0;my title\\007'\n")
	c.until("the title", func() bool { return len(c.terminals) == 1 && c.terminals[0].Title == "my title" })

	c.must("terminal.detach", protocol.TerminalParams{TerminalID: created.ID}, nil)
	before := c.shown[id].text
	again := c.attach(created.ID)
	c.typeIn(again, "echo end\n")
	c.waitOutput(again, "end\r\n")
	if text := c.shown[again].text; !strings.HasPrefix(text, "\x1bc") || !strings.Contains(text, before[2:]) || c.shown[id].text != before {
		t.Fatalf("shown again: %q, before: %q", text, before)
	}
	if replay := c.shown[again].replay; replay < len(before) {
		t.Errorf("%d bytes were seen before, want at least %d", replay, len(before))
	}

	// Closing asks when the shell runs a program.
	c.typeIn(again, "echo pid:$$\n")
	c.waitOutput(again, "pid:")
	var shell int
	c.until("the pid", func() bool {
		_, text, _ := strings.Cut(c.shown[again].text, "\npid:")
		n, _ := fmt.Sscanf(text, "%d\r\n", &shell)
		return n == 1 && strings.Contains(text, "\r\n")
	})
	c.typeIn(again, "/bin/sh -c 'echo run\"\"ning; exec sleep 100'\n")
	c.waitOutput(again, "running")
	if running := c.closeTerminal(created.ID, false); running != "sleep" && running != "sh" {
		t.Fatalf("closed while sleep runs: %q", running)
	}
	if running := c.closeTerminal(created.ID, true); running != "" {
		t.Fatalf("not closed: %q", running)
	}
	waitGone(t, shell)
	c.until("the list", func() bool { return len(c.terminals) == 0 })
	if err := c.call("terminal.attach", protocol.TerminalParams{TerminalID: created.ID}, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
		t.Fatalf("attached to a closed terminal: %v", err)
	}
}

func TestTerminalEnds(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	created := c.openTerminal(h.cwd)
	id := c.attach(created.ID)
	c.typeIn(id, "echo last' 'words; exit 3\n")
	c.until("the end", func() bool { return len(c.terminals) == 1 && c.terminals[0].Exit != nil })
	if exit := *c.terminals[0].Exit; exit != (protocol.TerminalExit{Code: 3}) {
		t.Errorf("exit: %+v", exit)
	}
	id = c.attach(created.ID)
	c.waitOutput(id, "last words")
	c.closeTerminal(created.ID, false)
	c.until("the list", func() bool { return len(c.terminals) == 0 })
}

func TestDaemonRestartKeepsTerminals(t *testing.T) {
	for name, crash := range map[string]bool{"restart": false, "crash": true} {
		t.Run(name, func(t *testing.T) {
			h := newHost(t, "")
			c := h.pair()
			created := c.openTerminal(h.cwd)
			id := c.attach(created.ID)
			c.resize(created.ID, 90, 33)
			c.typeIn(id, "while read line; do echo got:$line; done\n")
			c.typeIn(id, "first\n")
			c.waitOutput(id, "got:first")
			for _, word := range []string{"second", "third"} {
				h.restartDaemon(crash)
				c, _ = h.auth(c.credential)
				var list protocol.TerminalList
				c.must("terminals.watch", nil, &list)
				if len(list.Terminals) != 1 || list.Terminals[0].ID != created.ID || list.Terminals[0].Cols != 90 || list.Terminals[0].Cwd != created.Cwd {
					t.Fatalf("terminals after a restart: %+v", list)
				}
				id = c.attach(created.ID)
				c.waitOutput(id, "got:first")
				// Nothing of that may be answered again.
				if s := c.shown[id]; s.replay < strings.Index(s.text, "got:first") {
					t.Errorf("only %d bytes were seen before", s.replay)
				}
				c.typeIn(id, word+"\n")
				c.waitOutput(id, "got:"+word)
				if n := strings.Count(c.shown[id].text, "got:first"); n != 1 {
					t.Errorf("shown %d times", n)
				}
			}
			c.waitOutput(id, "got:second")
			if omp, terminals := h.keeper.Count(); omp != 0 || terminals != 1 {
				t.Errorf("%d omp processes, %d terminals", omp, terminals)
			}
			c.closeTerminal(created.ID, true)
			for range 100 {
				if _, terminals := h.keeper.Count(); terminals == 0 {
					return
				}
				time.Sleep(20 * time.Millisecond)
			}
			t.Error("the closed terminal still runs")
		})
	}
}

// A client that does not keep up starts over with the latest output, and holds up
// neither the program nor other clients.
func TestSlowTerminalClient(t *testing.T) {
	h := newHost(t, "")
	fast, slow := h.pair(), h.pair()
	created := fast.openTerminal(h.cwd)
	id, slowID := fast.attach(created.ID), slow.attach(created.ID)
	slow.busy = true
	fast.typeIn(id, "yes 0123456789 | head -c 3000000; echo; echo do''ne\n")
	fast.waitOutput(id, "done")
	slow.must("ping", nil, nil)
	slow.until("a full window", func() bool { return len(slow.shown[slowID].text) == protocol.TerminalWindow })
	if resets := slow.shown[slowID].resets; resets != 1 {
		t.Fatalf("%d resets before it goes on", resets)
	}
	slow.busy = false
	slow.sendBinary(protocol.BinaryTerminalAck, slowID, binary.BigEndian.AppendUint32(nil, protocol.TerminalWindow))
	slow.waitOutput(slowID, "done")
	s := slow.shown[slowID]
	if s.resets < 2 || len(s.text) > 600<<10 || !strings.HasPrefix(s.text, "\x1bc") {
		t.Errorf("%d resets, %d bytes, %q…", s.resets, len(s.text), s.text[:20])
	}
}

func TestTwoTerminalClients(t *testing.T) {
	h := newHost(t, "")
	first, second := h.pair(), h.pair()
	second.must("terminals.watch", nil, nil)
	created := first.openTerminal(h.cwd)
	a := first.attach(created.ID)
	first.resize(created.ID, 100, 30)
	b := second.attach(created.ID)
	first.typeIn(a, "stty -echo; echo re''ady; while read line; do echo got:$line; done\n")
	first.waitOutput(a, "ready")
	second.typeIn(b, "both\n")
	first.waitOutput(a, "got:both")
	second.waitOutput(b, "got:both")

	// The one that chose the size answers queries.
	answer := func(from string) {
		second.sendBinary(protocol.BinaryTerminalAnswer, b, []byte("second\n"))
		second.must("ping", nil, nil)
		first.sendBinary(protocol.BinaryTerminalAnswer, a, []byte("first\n"))
		first.must("ping", nil, nil)
		first.typeIn(a, "after-"+from+"\n")
		first.waitOutput(a, "got:after-"+from)
		_, text, _ := strings.Cut(first.shown[a].text, "got:both")
		if n := strings.Count(text, "got:"+from+"\r"); n != 1 || strings.Count(text, "got:") != 2 {
			t.Errorf("answers of %s: %q", from, text)
		}
		first.shown[a].text = "got:both"
	}
	answer("first")
	second.resize(created.ID, 40, 20)
	second.until("the size", func() bool { return len(second.terminals) == 1 && second.terminals[0].Cols == 40 })
	answer("second")
	second.ws.CloseNow()
	for range 100 {
		first.sendBinary(protocol.BinaryTerminalAnswer, a, []byte("alone\n"))
		first.must("ping", nil, nil)
		if strings.Contains(first.shown[a].text, "got:alone") {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Error("nobody answers after the other client left")
}
