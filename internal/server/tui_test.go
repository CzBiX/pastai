package server_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"pastai/internal/protocol"
)

// openTUI opens a session in omp's terminal UI and shows that.
func (c *client) openTUI(id string) (protocol.Terminal, uint32) {
	c.t.Helper()
	var opened protocol.Terminal
	c.must("session.openTerminal", protocol.OpenTerminalParams{SessionID: id, Cols: 100, Rows: 40}, &opened)
	if opened.SessionID != id {
		c.t.Fatalf("opened: %+v", opened)
	}
	c.waitTerminal(opened.ID)
	stream := c.attach(opened.ID)
	c.t.Cleanup(func() {
		if s := c.shown[stream]; c.t.Failed() && s != nil {
			c.t.Logf("terminal %s: …%q", opened.ID, s.text[max(0, len(s.text)-3000):])
		}
	})
	return opened, stream
}

// say sends a message in the web page and waits for the end of the turn.
func (c *client) say(id, text string) {
	c.t.Helper()
	c.prompt(id, text)
	c.waitText(protocol.ItemKindUser, text)
	c.waitText(protocol.ItemKindAssistant, "echo: "+text)
	c.waitStatus(protocol.SessionStatusIdle)
}

// enter types a line into a terminal UI, which takes keys that come at once with
// the text for a paste.
func (c *client) enter(stream uint32, text string) {
	c.t.Helper()
	c.typeIn(stream, text)
	time.Sleep(300 * time.Millisecond)
	c.typeIn(stream, "\r")
}

func (c *client) waitTerminal(id string) protocol.SessionState {
	c.t.Helper()
	return *c.wait("terminal "+id, func(ev protocol.SessionEvent) bool {
		if ev.Type == protocol.SessionEventTypeMoved {
			c.t.Fatalf("moved: %+v", ev)
		}
		return ev.Type == protocol.SessionEventTypeState && ev.State.Terminal == id
	}).State
}

// said are the messages of a session, in order.
func (c *client) said(id string) []string {
	c.t.Helper()
	var said []string
	for _, item := range c.subscribe(id, nil).Page.Items {
		if item.Kind == protocol.ItemKindUser || item.Kind == protocol.ItemKindAssistant {
			said = append(said, strings.TrimSpace(itemText(item)))
		}
	}
	return said
}

func (h *host) sessionFiles() []string {
	files, _ := filepath.Glob(filepath.Join(h.agentDir, "sessions", "*", "*.jsonl"))
	return files
}

func TestTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	id := c.create(h.cwd)
	c.say(id, "one")

	opened, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: one")
	c.enter(tui, "two")
	c.waitText(protocol.ItemKindUser, "two")
	c.waitText(protocol.ItemKindAssistant, "echo: two")
	c.enter(tui, "/quit")
	if state := c.waitTerminal(""); state.Status != protocol.SessionStatusIdle {
		t.Errorf("status after the terminal UI: %s", state.Status)
	}
	c.say(id, "three")
	c.until("the terminal to go", func() bool { return len(c.terminals) == 0 })

	opened, tui = c.openTUI(id)
	c.waitOutput(tui, "echo: three")
	c.enter(tui, "four")
	c.waitText(protocol.ItemKindAssistant, "echo: four")
	time.Sleep(time.Second)
	if running := c.closeTerminal(opened.ID, false); running != "" {
		t.Fatalf("asked to close it while idle: %q", running)
	}
	c.waitTerminal("")
	c.say(id, "five")

	want := []string{"one", "echo: one", "two", "echo: two", "three", "echo: three", "four", "echo: four", "five", "echo: five"}
	if said := c.said(id); !slices.Equal(said, want) {
		t.Errorf("said: %q", said)
	}
	if files := h.sessionFiles(); len(files) != 1 {
		t.Errorf("session files: %v", files)
	}
}

func TestTerminalUIRefused(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	open := protocol.OpenTerminalParams{SessionID: id, Cols: 100, Rows: 40}
	refused := func(what string, code protocol.ErrorCode, method string, params any) {
		t.Helper()
		if err := c.call(method, params, nil); err == nil || err.Code != code {
			t.Errorf("%s: %v", what, err)
		}
	}
	c.prompt(id, "slow: 40")
	c.waitStatus(protocol.SessionStatusWorking)
	refused("open during a turn", protocol.ErrorCodeSessionBusy, "session.openTerminal", open)
	c.waitStatus(protocol.SessionStatusIdle)
	c.prompt(id, `ask: <input name="a" type="text">`)
	request := c.waitRequest()
	refused("open while the agent asks", protocol.ErrorCodeSessionBusy, "session.openTerminal", open)
	c.must("session.answer", protocol.AnswerParams{SessionID: id, RequestID: request.ID, Data: map[string]json.RawMessage{"a": json.RawMessage(`"b"`)}}, nil)
	c.waitStatus(protocol.SessionStatusIdle)
	c.prompt(id, `call: bash {"i":"Sleeping","command":"(sleep 60) &"}`)
	c.wait("the job", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeJobs && len(ev.Jobs) > 0 && ev.Jobs[0].Status == protocol.JobStatusRunning
	})
	refused("open with a background task", protocol.ErrorCodeSessionBusy, "session.openTerminal", open)
	if !c.subscribe(id, nil).State.Running {
		t.Error("a refusal ended omp")
	}
	refused("open without a size", protocol.ErrorCodeBadRequest, "session.openTerminal", protocol.OpenTerminalParams{SessionID: id})

	id = c.create(h.cwd)
	c.say(id, "hello")
	items := c.subscribe(id, nil).Page.Items
	open.SessionID = id
	opened, _ := c.openTUI(id)
	session := protocol.SessionParams{SessionID: id}
	item := protocol.ItemParams{SessionID: id, ItemID: items[0].ID}
	for method, params := range map[string]any{
		"session.prompt":       protocol.PromptParams{SessionID: id, Text: "x"},
		"session.rename":       protocol.RenameParams{SessionID: id, Title: "x"},
		"session.delete":       session,
		"session.fork":         protocol.ForkParams{SessionID: id},
		"session.rewind":       item,
		"session.switchBranch": item,
		"session.resume":       session,
		"session.commands":     session,
		"session.models":       protocol.ModelsParams{SessionID: id},
		"session.setModel":     protocol.SetModelParams{SessionID: id, Provider: "fake", ModelID: "two"},
		"session.setThinking":  protocol.SetThinkingParams{SessionID: id, Level: "low"},
		"session.predictWord":  protocol.PredictWordParams{SessionID: id, Text: "hel"},
		"session.btw.ask":      protocol.BtwAskParams{SessionID: id, Question: "x"},
		"session.btw.history":  session,
	} {
		refused(method, protocol.ErrorCodeSessionInUse, method, params)
	}
	c.must("sessions.update", protocol.SessionUpdateParams{SessionID: id, Archived: ptr(true), Read: ptr(true)}, nil)
	if state := c.subscribe(id, nil).State; state.Running || state.HeldElsewhere || state.Terminal != opened.ID {
		t.Errorf("state: %+v", state)
	}
	var list protocol.SessionList
	c.must("sessions.watch", nil, &list)
	at := slices.IndexFunc(list.Sessions, func(s protocol.SessionSummary) bool { return s.ID == id })
	if at < 0 || !list.Sessions[at].Archived || list.Sessions[at].Terminal != opened.ID {
		t.Errorf("list: %+v", list.Sessions)
	}
	omp, terminals := h.keeper.Count()
	if omp != 1 || terminals != 1 {
		t.Errorf("%d omp processes, %d terminals", omp, terminals)
	}
}

// Two clients open the same session at the same moment: both get the one terminal.
func TestTwoOpenTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.say(id, "hello")
	other := h.pair()
	open := protocol.OpenTerminalParams{SessionID: id, Cols: 100, Rows: 40}
	other.send("session.openTerminal", open)
	var first, second protocol.Terminal
	c.must("session.openTerminal", open, &first)
	for second.ID == "" {
		a, err := other.read()
		if err != nil {
			t.Fatal(err)
		}
		if a.ID == other.nextID {
			if a.Error != nil {
				t.Fatal(a.Error)
			}
			_ = json.Unmarshal(a.Result, &second)
		}
	}
	if first.ID != second.ID {
		t.Errorf("two terminals: %s and %s", first.ID, second.ID)
	}
	// The program shows once the supervisor has started it, and a second one would have.
	other.waitOutput(other.attach(first.ID), "hello")
	if _, terminals := h.keeper.Count(); terminals != 1 {
		t.Errorf("%d terminals", terminals)
	}
}

func TestDaemonRestartKeepsTerminalUI(t *testing.T) {
	for name, crash := range map[string]bool{"restart": false, "crash": true} {
		t.Run(name, func(t *testing.T) {
			h := newHost(t, "")
			c := h.pair()
			id := c.create(h.cwd)
			c.say(id, "one")
			opened, tui := c.openTUI(id)
			c.waitOutput(tui, "echo: one")

			h.restartDaemon(crash)
			c, _ = h.auth(c.credential)
			prompt := protocol.PromptParams{SessionID: id, Text: "x"}
			if err := c.call("session.prompt", prompt, nil); err == nil || err.Code != protocol.ErrorCodeSessionInUse {
				t.Fatalf("prompt after the restart: %v", err)
			}
			if state := c.subscribe(id, nil).State; state.Terminal != opened.ID {
				t.Fatalf("state after the restart: %+v", state)
			}
			c.must("terminals.watch", nil, nil)
			tui = c.attach(opened.ID)
			c.enter(tui, "two")
			c.waitText(protocol.ItemKindAssistant, "echo: two")

			// It ends while no daemon runs.
			c.enter(tui, "/quit")
			// Once this is answered, the daemon has passed the keys on.
			c.must("ping", nil, nil)
			h.stopDaemon()
			running := 1
			for range 200 {
				if _, running = h.keeper.Count(); running == 0 {
					break
				}
				time.Sleep(50 * time.Millisecond)
			}
			if running != 0 {
				t.Fatal("the terminal UI did not end")
			}
			h.start()
			c, _ = h.auth(c.credential)
			if state := c.subscribe(id, nil).State; state.Terminal != "" {
				t.Fatalf("state after its end: %+v", state)
			}
			c.say(id, "three")
			opened, _ = c.openTUI(id)
			c.closeTerminal(opened.ID, true)
			c.waitTerminal("")
			h.restartDaemon(crash)
			c, _ = h.auth(c.credential)
			c.subscribe(id, nil)
			c.say(id, "four")
			want := []string{"one", "echo: one", "two", "echo: two", "three", "echo: three", "four", "echo: four"}
			if said := c.said(id); !slices.Equal(said, want) {
				t.Errorf("said: %q", said)
			}
			if files := h.sessionFiles(); len(files) != 1 {
				t.Errorf("session files: %v", files)
			}
		})
	}
}

func TestTerminalUISwitchesSession(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	id := c.create(h.cwd)
	c.say(id, "one")
	_, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: one")
	c.enter(tui, "/new")
	time.Sleep(time.Second)
	c.enter(tui, "elsewhere")
	c.waitOutput(tui, "echo: elsewhere")
	// The terminal UI has the new session now; the old one stays with it too.
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: id, Text: "x"}, nil); err == nil || err.Code != protocol.ErrorCodeSessionInUse {
		t.Fatalf("prompt in the old session: %v", err)
	}
	var next string
	for range 100 {
		var list protocol.SessionList
		c.must("sessions.watch", nil, &list)
		for _, session := range list.Sessions {
			if session.ID != id {
				next = session.ID
			}
		}
		if next != "" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: next, Text: "x"}, nil); err == nil || err.Code != protocol.ErrorCodeSessionInUse {
		t.Fatalf("prompt in the new session: %v", err)
	}
	c.enter(tui, "/quit")
	c.waitTerminal("")
	c.say(id, "two")
	if said := c.said(id); !slices.Equal(said, []string{"one", "echo: one", "two", "echo: two"}) {
		t.Errorf("said: %q", said)
	}
	c.subscribe(next, nil)
	c.say(next, "more")
	if files := h.sessionFiles(); len(files) != 2 {
		t.Errorf("session files: %v", files)
	}
}

// Closing asks while the agent works; the messages up to then are kept.
func TestCloseWorkingTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	id := c.create(h.cwd)
	c.say(id, "one")
	opened, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: one")
	c.enter(tui, "bash: sleep 30")
	c.waitStatus(protocol.SessionStatusWorking)
	c.waitOutput(tui, "sleep 30")
	if running := c.closeTerminal(opened.ID, false); running != "omp" {
		t.Fatalf("closed while the agent works: %q", running)
	}
	c.closeTerminal(opened.ID, true)
	if state := c.waitTerminal(""); state.Status != protocol.SessionStatusInterrupted {
		t.Errorf("status: %s", state.Status)
	}
	c.say(id, "two")
	if said := c.said(id); len(said) < 5 || said[2] != "bash: sleep 30" || said[len(said)-1] != "echo: two" {
		t.Errorf("said: %q", said)
	}
	if files := h.sessionFiles(); len(files) != 1 {
		t.Errorf("session files: %v", files)
	}
}

// A draft opens under its id, with the model chosen for it.
func TestDraftInTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	id := c.create(h.cwd)
	c.must("session.setModel", protocol.SetModelParams{SessionID: id, Provider: "fake", ModelID: "two"}, nil)
	c.must("session.setThinking", protocol.SetThinkingParams{SessionID: id, Level: "low"}, nil)
	opened, _ := c.openTUI(id)
	c.closeTerminal(opened.ID, false)
	// Nothing was said, so it is a draft again, with the same choice.
	c.waitTerminal("")
	c.wait("omp for the draft", func(ev protocol.SessionEvent) bool {
		if ev.Type != protocol.SessionEventTypeState || !ev.State.Running {
			return false
		}
		if ev.State.Model == nil || ev.State.Model.ID != "two" || ev.State.Thinking != "low" {
			t.Errorf("draft after the terminal UI: %+v, %s", ev.State.Model, ev.State.Thinking)
		}
		return true
	})
	if files := h.sessionFiles(); len(files) != 0 {
		t.Fatalf("session files of a draft: %v", files)
	}
	_, tui := c.openTUI(id)
	c.waitOutput(tui, "project")
	time.Sleep(time.Second)
	c.enter(tui, "one")
	if item := c.waitText(protocol.ItemKindAssistant, "echo: one"); item.Model != "two" {
		t.Errorf("model: %s", item.Model)
	}
	c.enter(tui, "/quit")
	c.waitTerminal("")
	c.say(id, "two")
	if said := c.said(id); !slices.Equal(said, []string{"one", "echo: one", "two", "echo: two"}) {
		t.Errorf("said: %q", said)
	}
	if files := h.sessionFiles(); len(files) != 1 {
		t.Errorf("session files: %v", files)
	}
}

// The terminal UI goes on where the page is, also when no omp was told.
func TestBranchInTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.say(id, "one")
	c.say(id, "old")
	items := c.subscribe(id, nil).Page.Items
	old := items[2]
	c.must("session.rewind", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	c.say(id, "new")
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.must("terminals.watch", nil, nil)
	c.subscribe(id, nil)
	c.must("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	_, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: old")
	c.enter(tui, "more")
	c.waitText(protocol.ItemKindAssistant, "echo: more")
	c.enter(tui, "/quit")
	c.waitTerminal("")
	c.say(id, "last")
	want := []string{"one", "echo: one", "old", "echo: old", "more", "echo: more", "last", "echo: last"}
	if said := c.said(id); !slices.Equal(said, want) {
		t.Errorf("said: %q", said)
	}
	if files := h.sessionFiles(); len(files) != 1 {
		t.Errorf("session files: %v", files)
	}
}

// When the model is gone, the terminal UI takes another one, or ends with a message
// that stays on screen.
func TestMissingModelInTerminalUI(t *testing.T) {
	for name, config := range map[string]string{"another": "", "none": "retry:\n  modelFallback: false\n"} {
		t.Run(name, func(t *testing.T) {
			h := newHost(t, config)
			c := h.pair()
			id := c.create(h.cwd)
			c.say(id, "one")
			h.stop()
			file := h.sessionFiles()[0]
			data, _ := os.ReadFile(file)
			text := strings.NewReplacer(`"fake/one"`, `"gone/one"`, `"provider":"fake"`, `"provider":"gone"`).Replace(string(data))
			if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
			h.start()
			c, _ = h.auth(c.credential)
			c.must("terminals.watch", nil, nil)
			c.subscribe(id, nil)
			opened, tui := c.openTUI(id)
			if config == "" {
				c.waitOutput(tui, "echo: one")
				c.enter(tui, "two")
				c.waitText(protocol.ItemKindAssistant, "echo: two")
				return
			}
			c.waitOutput(tui, "Could not restore model")
			c.waitTerminal("")
			c.until("the exit", func() bool { return len(c.terminals) == 1 && c.terminals[0].Exit != nil })
			if ended := c.terminals[0]; ended.ID != opened.ID || ended.Exit.Code == 0 {
				t.Errorf("terminal: %+v", ended)
			}
			if err := c.call("session.prompt", protocol.PromptParams{SessionID: id, Text: "x"}, nil); err == nil || err.Code != protocol.ErrorCodeModelUnavailable {
				t.Errorf("prompt: %v", err)
			}
		})
	}
}

// A session deleted in the terminal UI is gone here too.
func TestDeleteInTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.say(id, "one")
	_, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: one")
	c.enter(tui, "/delete")
	for range 100 {
		if len(h.sessionFiles()) == 0 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if files := h.sessionFiles(); len(files) != 0 {
		t.Fatalf("session files: %v", files)
	}
	var list protocol.SessionList
	c.must("sessions.watch", nil, &list)
	for _, session := range list.Sessions {
		if session.Status == "" {
			t.Errorf("listed without a status: %+v", session)
		}
	}
	c.enter(tui, "/quit")
	moved := c.wait("the deletion", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeMoved })
	if moved.Reason != protocol.MoveReasonDeleted || moved.NewSessionID != "" {
		t.Errorf("moved: %+v", moved)
	}
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: id, Text: "x"}, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
		t.Errorf("prompt: %v", err)
	}
}

// Nothing around the terminal UI could continue it after its suspend key.
func TestSuspendTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.say(id, "one")
	opened, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: one")
	c.typeIn(tui, "\x1a")
	time.Sleep(time.Second)
	c.enter(tui, "two")
	c.waitText(protocol.ItemKindAssistant, "echo: two")
	// Also right after the key.
	c.typeIn(tui, "\x1a")
	c.must("ping", nil, nil)
	started := time.Now()
	c.closeTerminal(opened.ID, true)
	c.waitTerminal("")
	if took := time.Since(started); took > 4*time.Second {
		t.Errorf("closing took %s: omp was killed", took)
	}
	c.say(id, "three")
	if said := c.said(id); !slices.Equal(said, []string{"one", "echo: one", "two", "echo: two", "three", "echo: three"}) {
		t.Errorf("said: %q", said)
	}
}

// Without the extension its command would go to the model as a message.
func TestBranchWithoutExtension(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.say(id, "one")
	c.say(id, "old")
	old := c.subscribe(id, nil).Page.Items[2]
	c.must("session.rewind", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	c.say(id, "new")
	h.stop()
	path := filepath.Join(h.data, "omp-extension.js")
	if err := errors.Join(os.Remove(path), os.Mkdir(path, 0o700)); err != nil {
		t.Fatal(err)
	}
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	c.must("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	open := protocol.OpenTerminalParams{SessionID: id, Cols: 100, Rows: 40}
	if err := c.call("session.openTerminal", open, nil); err == nil || !strings.Contains(err.Message, "extension") {
		t.Fatalf("opened: %v", err)
	}
	if said := c.said(id); !slices.Equal(said, []string{"one", "echo: one", "old", "echo: old"}) {
		t.Errorf("said: %q", said)
	}
	c.say(id, "more")
}

// The conversation of a subagent that the terminal UI runs ends here too.
func TestSubagentOfTerminalUI(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.say(id, "one")
	_, tui := c.openTUI(id)
	c.waitOutput(tui, "echo: one")
	c.enter(tui, `call: task {"i":"Delegating","context":"x","tasks":[{"name":"Long","task":"slow: 100","solutionSpace":"x"}]}`)
	c.wait("the subagent", func(ev protocol.SessionEvent) bool {
		return slices.ContainsFunc(ev.Agents, func(a protocol.Subagent) bool { return a.ID == "Long" })
	})
	own := id + "/Long"
	if state := c.subscribe(own, nil).State; state.Status != protocol.SessionStatusWorking {
		t.Fatalf("the subagent does not work: %+v", state.Subagent)
	}
	c.wait("its end", func(ev protocol.SessionEvent) bool {
		return ev.SessionID == own && ev.Type == protocol.SessionEventTypeState && ev.State.Status == protocol.SessionStatusIdle
	})
}
