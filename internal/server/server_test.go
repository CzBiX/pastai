package server_test

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"

	"pastai/internal/fakemodel"
	"pastai/internal/files"
	"pastai/internal/git"
	"pastai/internal/hub"
	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/server"
	"pastai/internal/store"
	"pastai/internal/supervisor"
	"pastai/internal/terminal"
)

// host is a daemon with its own data and omp agent directory.
type host struct {
	t        *testing.T
	agentDir string
	cwd      string
	data     string
	model    *httptest.Server

	keeper    *supervisor.Keeper
	processes *supervisor.Client
	hub       *hub.Hub
	terminals *terminal.Manager
	api       *server.Server
	web       *httptest.Server
	db        *store.Store
}

func newHost(t *testing.T, config string) *host {
	t.Helper()
	if _, err := exec.LookPath("omp"); err != nil {
		t.Skip("omp is not installed")
	}
	// Session directories are named after resolved paths.
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := &host{t: t, agentDir: filepath.Join(root, "agent"), cwd: filepath.Join(root, "project"), data: root}
	if err := os.Mkdir(h.cwd, 0o700); err != nil {
		t.Fatal(err)
	}
	h.model = httptest.NewServer(fakemodel.Handler())
	t.Cleanup(h.model.Close)
	if err := fakemodel.WriteAgentDir(h.agentDir, h.model.URL, config); err != nil {
		t.Fatal(err)
	}
	h.start()
	t.Cleanup(func() { h.stop() })
	return h
}

func (h *host) start() {
	h.t.Helper()
	if h.keeper == nil {
		h.keeper = supervisor.NewKeeper()
	}
	processes, err := h.keeper.Connect()
	if err != nil {
		h.t.Fatal(err)
	}
	path, _ := exec.LookPath("omp")
	db, err := store.Open(filepath.Join(h.data, "pastai.db"))
	if err != nil {
		h.t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(h.t.Output(), nil))
	env := append(os.Environ(), "PI_CODING_AGENT_DIR="+h.agentDir)
	h.db, h.processes = db, processes
	h.terminals = terminal.New(terminal.Config{Env: append(slices.Clip(env), "SHELL=/bin/sh", "HOME="+h.data, "PS1=$ ", "BASH_SILENCE_DEPRECATION_WARNING=1"), Processes: processes, Log: log})
	h.hub = hub.New(hub.Config{
		Omp: path, Env: env, Processes: processes, Terminals: h.terminals, Dirs: omp.ResolveDirs(omp.Getenv(env), h.data), Store: db, Data: h.data, IdleTimeout: time.Hour, Log: log,
	})
	// Without git, files work and changes do not.
	gitPath, _ := omp.LookPath(env, "git")
	repositories := git.New(git.Config{Path: gitPath, Env: env})
	h.api = server.New(server.Config{
		Hub: h.hub, Files: files.New(files.Config{Git: repositories}), Git: repositories, Terminals: h.terminals,
		Store: db, Web: fstest.MapFS{"index.html": {Data: []byte("app")}}, Log: log,
	})
	h.web = httptest.NewServer(h.api.Handler())
}

// stop also stops the supervisor, and with it omp.
func (h *host) stop() {
	h.stopDaemon()
	if h.keeper != nil {
		h.keeper.Close()
		h.keeper = nil
	}
}

func (h *host) stopDaemon() {
	if h.hub == nil {
		return
	}
	h.api.Close()
	h.terminals.Close()
	h.hub.Close()
	h.web.Close()
	h.db.Close()
	h.hub = nil
}

type client struct {
	t         *testing.T
	ws        *websocket.Conn
	nextID    int64
	events    []protocol.SessionEvent
	binary    []byte
	shown     map[uint32]*shown
	terminals []protocol.Terminal
	// busy: it does not acknowledge the output of terminals.
	busy       bool
	credential string
	deviceID   string
}

type answer struct {
	ID     int64           `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *protocol.Error `json:"error"`
	Event  string          `json:"event"`
	Data   json.RawMessage `json:"data"`
}

func (h *host) dial() *client {
	h.t.Helper()
	ws, _, err := websocket.Dial(h.t.Context(), "ws"+strings.TrimPrefix(h.web.URL, "http")+"/ws", nil)
	if err != nil {
		h.t.Fatal(err)
	}
	ws.SetReadLimit(-1)
	h.t.Cleanup(func() { ws.CloseNow() })
	return &client{t: h.t, ws: ws, shown: map[uint32]*shown{}}
}

func (h *host) pair() *client {
	h.t.Helper()
	c := h.dial()
	var hello protocol.Hello
	c.must("pair", protocol.PairParams{ProtocolVersion: protocol.Version, Token: h.api.PairToken(), DeviceName: "test"}, &hello)
	c.credential, c.deviceID = hello.Credential, hello.DeviceID
	return c
}

func (h *host) auth(credential string) (*client, *protocol.Error) {
	h.t.Helper()
	c := h.dial()
	c.credential = credential
	return c, c.call("auth", protocol.AuthParams{ProtocolVersion: protocol.Version, Credential: credential}, nil)
}

// read handles one frame: events are kept, an answer is returned.
func (c *client) read() (answer, error) {
	ctx, cancel := context.WithTimeout(c.t.Context(), 20*time.Second)
	defer cancel()
	kind, data, err := c.ws.Read(ctx)
	if err != nil {
		return answer{}, err
	}
	if kind == websocket.MessageBinary {
		if data[0] == protocol.BinaryDownload {
			c.binary = append(c.binary, data[5:]...)
		} else {
			c.show(data)
		}
		return answer{}, nil
	}
	var a answer
	if err := json.Unmarshal(data, &a); err != nil {
		c.t.Fatal(err)
	}
	if a.Event == "session" {
		var ev protocol.SessionEvent
		if err := json.Unmarshal(a.Data, &ev); err != nil {
			c.t.Fatal(err)
		}
		c.events = append(c.events, ev)
	}
	if a.Event == "terminals" {
		c.listed(a.Data)
	}
	return a, nil
}

// send makes a request without waiting for its answer.
func (c *client) send(method string, params any) {
	c.t.Helper()
	c.nextID++
	raw, _ := json.Marshal(params)
	data, _ := json.Marshal(protocol.ClientFrame{ID: c.nextID, Method: method, Params: raw})
	if err := c.ws.Write(c.t.Context(), websocket.MessageText, data); err != nil {
		c.t.Fatalf("%s: %v", method, err)
	}
}

func (c *client) call(method string, params, out any) *protocol.Error {
	c.t.Helper()
	c.send(method, params)
	for {
		a, err := c.read()
		if err != nil {
			c.t.Fatalf("%s: %v", method, err)
		}
		if a.ID != c.nextID {
			continue
		}
		if a.Error != nil {
			return a.Error
		}
		if out != nil {
			if err := json.Unmarshal(a.Result, out); err != nil {
				c.t.Fatal(err)
			}
		}
		return nil
	}
}

func (c *client) must(method string, params, out any) {
	c.t.Helper()
	if err := c.call(method, params, out); err != nil {
		c.t.Fatalf("%s: %s: %s", method, err.Code, err.Message)
	}
}

// wait returns the first event since the last wait that matches.
func (c *client) wait(what string, match func(protocol.SessionEvent) bool) protocol.SessionEvent {
	c.t.Helper()
	for i := 0; ; i++ {
		for i >= len(c.events) {
			if _, err := c.read(); err != nil {
				c.t.Fatalf("waiting for %s: %v", what, err)
			}
		}
		if ev := c.events[i]; match(ev) {
			c.events = c.events[i+1:]
			return ev
		}
	}
}

// waitText returns the first matching item since the last wait. One event can
// carry several items; those after the match are left for the next wait.
func (c *client) waitText(kind protocol.ItemKind, text string) protocol.Item {
	c.t.Helper()
	var found protocol.Item
	var rest []protocol.Item
	c.wait(string(kind)+" "+text, func(ev protocol.SessionEvent) bool {
		items := ev.Items
		if ev.Page != nil {
			items = ev.Page.Items
		}
		for i, item := range items {
			if item.Kind == kind && strings.Contains(itemText(item), text) {
				found, rest = item, items[i+1:]
				return true
			}
		}
		return false
	})
	if len(rest) > 0 {
		left := protocol.SessionEvent{Type: protocol.SessionEventTypeItems, Items: rest}
		c.events = append([]protocol.SessionEvent{left}, c.events...)
	}
	return found
}

func (c *client) waitStatus(status protocol.SessionStatus) protocol.SessionState {
	c.t.Helper()
	ev := c.wait("status "+string(status), func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && ev.State.Status == status
	})
	return *ev.State
}

func (c *client) waitRequest() protocol.Request {
	c.t.Helper()
	return *c.wait("request", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeRequest }).Request
}

func itemText(item protocol.Item) string {
	var parts []string
	for _, block := range item.Blocks {
		parts = append(parts, block.Text, string(block.Args))
	}
	return strings.Join(parts, "\n")
}

func (c *client) subscribe(id string, cursor *protocol.Cursor) *protocol.Snapshot {
	c.t.Helper()
	var result protocol.SubscribeResult
	c.must("session.subscribe", protocol.SubscribeParams{SessionID: id, Cursor: cursor}, &result)
	return result.Snapshot
}

func (c *client) create(cwd string) string {
	c.t.Helper()
	var created protocol.SessionParams
	c.must("session.create", protocol.CreateParams{Cwd: cwd}, &created)
	// Starts omp, so that no event of the start follows.
	c.must("session.commands", protocol.SessionParams{SessionID: created.SessionID}, nil)
	if !c.subscribe(created.SessionID, nil).State.Running {
		c.t.Fatal("omp is not running")
	}
	return created.SessionID
}

func (c *client) prompt(id, text string) {
	c.t.Helper()
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: text}, nil)
}

func ptr[T any](v T) *T { return &v }

func TestContextBreakdown(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	prompt := strings.Repeat("show context usage across user messages, tool output and system instructions. ", 12)
	c.prompt(id, prompt)
	c.waitText(protocol.ItemKindAssistant, "echo: show context usage")
	params := protocol.SessionParams{SessionID: id}
	var details *protocol.ContextBreakdown
	c.must("session.contextBreakdown", params, &details)
	if details == nil || details.Window != 100000 || details.Used <= 0 || details.Available <= 0 {
		t.Fatalf("expected the fake model's context budget: %+v", details)
	}
	if details.Used+details.Available+details.Reserved != details.Window {
		t.Errorf("the context budget does not add up: %+v", details)
	}
	byCategory := make(map[string]int64)
	var sum int64
	for _, category := range details.Categories {
		byCategory[category.ID] = category.Tokens
		sum += category.Tokens
	}
	if sum != details.Used || byCategory["user-messages"] <= 0 || byCategory["assistant-messages"] <= 0 {
		t.Errorf("expected current user and assistant messages to contribute to used context (%d): %v", details.Used, byCategory)
	}

	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.must("session.contextBreakdown", params, &details)
	if details != nil || c.subscribe(id, nil).State.Running {
		t.Fatal("inspecting history started omp or returned a live breakdown")
	}
}

func TestSessionAddressServesPage(t *testing.T) {
	handler := server.New(server.Config{Web: fstest.MapFS{"index.html": {Data: []byte("app")}}}).Handler()
	for path, want := range map[string]int{
		"/": http.StatusOK, "/h/host/session/id": http.StatusOK, "/h/host/terminal/id": http.StatusOK,
		"/h/host/file?cwd=/a&path=b.go": http.StatusOK,
		"/assets/gone.js":               http.StatusNotFound, "/other": http.StatusNotFound,
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != want || (want == http.StatusOK && w.Body.String() != "app") {
			t.Errorf("GET %s: %d %q", path, w.Code, w.Body)
		}
	}
}

func TestDevelopmentReplacesServiceWorker(t *testing.T) {
	for _, development := range []bool{false, true} {
		handler := server.New(server.Config{Web: fstest.MapFS{"sw.js": {Data: []byte("built")}}, Development: development}).Handler()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/sw.js", nil))
		if w.Code != http.StatusOK || (w.Body.String() != "built") != development {
			t.Errorf("development %t: %d %q", development, w.Code, w.Body)
		}
		// Browsers refuse a worker of another type.
		if kind := w.Header().Get("Content-Type"); !strings.HasPrefix(kind, "text/javascript") {
			t.Errorf("development %t: Content-Type %q", development, kind)
		}
	}
}

func TestHostTitle(t *testing.T) {
	h := newHost(t, "")
	first, second := h.pair(), h.pair()
	renamed := func(c *client) string {
		for {
			a, err := c.read()
			if err != nil {
				t.Fatal(err)
			}
			if a.Event == "host" {
				var host protocol.HostTitle
				if err := json.Unmarshal(a.Data, &host); err != nil {
					t.Fatal(err)
				}
				return host.Title
			}
		}
	}
	hello := func() (hello protocol.Hello) {
		h.dial().must("auth", protocol.AuthParams{ProtocolVersion: protocol.Version, Credential: first.credential}, &hello)
		return hello
	}
	first.must("host.rename", protocol.HostTitle{Title: "  " + strings.Repeat("机", 70)}, nil)
	if got := renamed(second); got != strings.Repeat("机", 60) {
		t.Fatalf("title sent to the other device: %q", got)
	}
	first.must("host.rename", protocol.HostTitle{Title: " Build box "}, nil)
	if got := renamed(second); got != "Build box" {
		t.Fatalf("title sent to the other device: %q", got)
	}
	h.stop()
	h.start()
	if got := hello(); got.HostTitle != "Build box" || got.HostName == "" {
		t.Fatalf("after a restart: %+v", got)
	}
	again, err := h.auth(first.credential)
	if err != nil {
		t.Fatal(err)
	}
	again.must("host.rename", protocol.HostTitle{Title: " "}, nil)
	if got := hello(); got.HostTitle != "" {
		t.Fatalf("title after removing it: %q", got.HostTitle)
	}
}

func TestTabs(t *testing.T) {
	h := newHost(t, "")
	first, second := h.pair(), h.pair()
	tab := func(key string) protocol.OpenTab {
		return protocol.OpenTab{Key: key, Kind: "session", SessionID: key}
	}
	keys := func(list protocol.TabList) string {
		var keys []string
		for _, tab := range list.Tabs {
			keys = append(keys, tab.Key)
		}
		return strings.Join(keys, " ")
	}
	told := func() string {
		for {
			a, err := second.read()
			if err != nil {
				t.Fatal(err)
			}
			if a.Event != "tabs" {
				continue
			}
			var list protocol.TabList
			if err := json.Unmarshal(a.Data, &list); err != nil {
				t.Fatal(err)
			}
			return keys(list)
		}
	}
	for _, step := range []struct {
		change protocol.TabsUpdateParams
		want   string
	}{
		{protocol.TabsUpdateParams{Open: []protocol.TabPlace{{Tab: tab("a")}, {Tab: tab("b"), After: "a"}, {Tab: tab("c")}}}, "a b c"},
		{protocol.TabsUpdateParams{Open: []protocol.TabPlace{{Tab: tab("d"), After: "a", Before: "b"}}}, "a d b c"},
		{protocol.TabsUpdateParams{Open: []protocol.TabPlace{{Tab: tab("c"), Before: "a"}}}, "c a d b"},
		{protocol.TabsUpdateParams{Open: []protocol.TabPlace{{Tab: tab("c"), After: "d"}}}, "a d c b"},
		{protocol.TabsUpdateParams{Open: []protocol.TabPlace{{Tab: tab("e"), After: "gone"}}, Close: []string{"d", "gone"}}, "a c b e"},
	} {
		first.must("tabs.update", step.change, nil)
		if got := told(); got != step.want {
			t.Fatalf("tabs %q, want %q", got, step.want)
		}
	}
	if err := first.call("tabs.update", protocol.TabsUpdateParams{Open: []protocol.TabPlace{{}}}, nil); err == nil || err.Code != protocol.ErrorCodeBadRequest {
		t.Fatalf("tab without a key: %v", err)
	}
	h.stop()
	h.start()
	again, err := h.auth(first.credential)
	if err != nil {
		t.Fatal(err)
	}
	var list protocol.TabList
	again.must("tabs.list", struct{}{}, &list)
	if got := keys(list); got != "a c b e" {
		t.Fatalf("tabs after a restart: %q", got)
	}
}

func TestPairing(t *testing.T) {
	h := newHost(t, "")

	if err := h.dial().call("sessions.watch", struct{}{}, nil); err == nil || err.Code != protocol.ErrorCodeUnauthorized {
		t.Fatalf("unauthenticated request: %v", err)
	}
	if err := h.dial().call("pair", protocol.PairParams{ProtocolVersion: protocol.Version, Token: "wrong"}, nil); err == nil {
		t.Fatal("paired with a wrong token")
	}
	first := h.pair()
	second := h.pair()

	// A restart invalidates the token but not the devices.
	token := h.api.PairToken()
	h.stop()
	h.start()
	if h.api.PairToken() == token {
		t.Fatal("pairing token survived a restart")
	}
	again, err := h.auth(first.credential)
	if err != nil {
		t.Fatalf("auth after restart: %v", err)
	}
	victim, err := h.auth(second.credential)
	if err != nil {
		t.Fatal(err)
	}

	var devices []protocol.Device
	again.must("devices.list", nil, &devices)
	if len(devices) != 2 || !devices[0].Current || !devices[1].Online {
		t.Fatalf("devices: %+v", devices)
	}
	again.must("devices.revoke", protocol.DeviceParams{DeviceID: second.deviceID}, nil)
	for {
		if _, err := victim.read(); err != nil {
			if code := websocket.CloseStatus(err); code != 4001 {
				t.Fatalf("revoked device: %v", err)
			}
			break
		}
	}
	if _, err := h.auth(second.credential); err == nil {
		t.Fatal("revoked credential still works")
	}
}

// A new session is a draft until its first message: omp starts when it is shown,
// for the settings it will have, and a draft whose process ended is still usable.
func TestDraft(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	var created protocol.SessionParams
	c.must("session.create", protocol.CreateParams{Cwd: h.cwd}, &created)
	id := created.SessionID
	listed := func() []protocol.SessionSummary {
		t.Helper()
		var list protocol.SessionList
		c.must("sessions.watch", nil, &list)
		return list.Sessions
	}
	draft := func(id string) {
		t.Helper()
		if state := c.subscribe(id, nil).State; state.Cwd == "" {
			t.Errorf("draft: %+v", state)
		}
		c.readUntilRunning(id)
		if state := c.subscribe(id, nil).State; state.Model == nil || state.Model.ID != "one" || state.Context == nil || state.Context.Window == 0 {
			t.Errorf("settings of a draft: %+v", state)
		}
		if rows := listed(); slices.ContainsFunc(rows, func(row protocol.SessionSummary) bool { return row.ID == id }) {
			t.Errorf("a draft is listed: %+v", rows)
		}
	}
	next := func(id string) string {
		t.Helper()
		var result protocol.PromptResult
		c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: "/new"}, &result)
		if result.SessionID == "" || result.SessionID == id {
			t.Fatalf("/new: %+v", result)
		}
		return result.SessionID
	}
	draft(id)
	draft(next(id))

	// An outdated page sends /close, which must not reach the model.
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: id, Text: "/close"}, nil); err == nil || !strings.Contains(err.Message, "Reload the page") {
		t.Errorf("/close: %v", err)
	}

	if err := exec.Command("pkill", "-f", "--", "--session-id "+id).Run(); err != nil {
		t.Fatal(err)
	}
	c.wait("the process to end", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && !ev.State.Running && ev.State.Status == protocol.SessionStatusIdle
	})
	draft(id)

	c.prompt(id, "first")
	c.waitText(protocol.ItemKindAssistant, "echo: first")
	if rows := listed(); len(rows) != 1 || rows[0].ID != id {
		t.Errorf("list after the first message: %+v", rows)
	}

	// Also from a session only known by its file.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	draft(next(id))
	if c.subscribe(id, nil).State.Running {
		t.Error("/new started omp for the old session")
	}
}

// omp failing to start fails the message, not the session.
func TestDraftSurvivesFailedStart(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	var created protocol.SessionParams
	c.must("session.create", protocol.CreateParams{Cwd: h.cwd}, &created)
	away := h.cwd + "-away"
	if err := os.Rename(h.cwd, away); err != nil {
		t.Fatal(err)
	}
	c.subscribe(created.SessionID, nil)
	message := protocol.PromptParams{SessionID: created.SessionID, Text: "again"}
	if err := c.call("session.prompt", message, nil); err == nil {
		t.Fatal("sent without a directory")
	}
	if err := os.Rename(away, h.cwd); err != nil {
		t.Fatal(err)
	}
	c.must("session.prompt", message, nil)
	c.waitText(protocol.ItemKindAssistant, "echo: again")
}

func TestConversation(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)

	c.prompt(id, "slow: 20")
	c.wait("streamed text", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeDelta })
	item := c.waitText(protocol.ItemKindAssistant, "word19")
	if item.Model != "one" {
		t.Errorf("model = %q", item.Model)
	}
	// omp titles nothing in RPC mode; the daemon asks for it.
	c.wait("title", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && ev.State.Title == fakemodel.Title
	})

	// Queue a follow-up while the agent works, then take it back.
	c.prompt(id, "slow: 100")
	c.waitStatus(protocol.SessionStatusWorking)
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: "later", FollowUp: true}, nil)
	c.wait("queue", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && len(ev.State.Queue.FollowUp) == 1
	})
	var aborted protocol.AbortResult
	c.must("session.abort", protocol.SessionParams{SessionID: id}, &aborted)
	if len(aborted.Restored) != 1 || aborted.Restored[0].Text != "later" {
		t.Errorf("restored = %+v", aborted.Restored)
	}
	c.waitStatus(protocol.SessionStatusAborted)

	// A tool call and its result.
	c.prompt(id, "bash: echo hel''lo")
	call := c.waitText(protocol.ItemKindAssistant, "echo hel''lo")
	result := c.waitText(protocol.ItemKindToolResult, "hello")
	if call.Blocks[0].ToolCallID != result.ToolCallID {
		t.Errorf("result %q does not answer call %q", result.ToolCallID, call.Blocks[0].ToolCallID)
	}
	c.waitText(protocol.ItemKindAssistant, "tool said: hello")
	state := c.waitStatus(protocol.SessionStatusIdle)
	if u := state.Usage; u == nil || u.CacheHit != 0.8 || u.Input == 0 || u.Output == 0 {
		t.Errorf("usage = %+v", u)
	}

	// The same history comes from the file, without starting omp.
	live := c.subscribe(id, nil).Page.Items
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	snap := c.subscribe(id, nil)
	if snap.State.Running {
		t.Error("viewing history started omp")
	}
	if got, want := mustJSON(t, snap.Page.Items), mustJSON(t, live); got != want {
		t.Errorf("history from file differs\nfile: %s\nlive: %s", got, want)
	}
	if snap.State.Title != fakemodel.Title || snap.State.Model == nil || snap.State.Model.ID != "one" {
		t.Errorf("state from file: %+v", snap.State)
	}

	// Going on resumes the same session.
	c.prompt(id, "again")
	c.waitText(protocol.ItemKindAssistant, "echo: again")
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestReconnect(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "slow: 30")
	last := c.wait("streamed text", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeDelta })
	snap := c.subscribe(id, nil)
	cursor := protocol.Cursor{Epoch: snap.Cursor.Epoch, Seq: last.Seq}
	c.ws.CloseNow()

	time.Sleep(300 * time.Millisecond)
	c, _ = h.auth(c.credential)
	if snap := c.subscribe(id, &cursor); snap != nil {
		t.Fatal("got a snapshot although the events were kept")
	}
	// Every event exactly once, in order.
	next := cursor.Seq + 1
	c.wait("end of reply", func(ev protocol.SessionEvent) bool {
		if ev.Seq != next {
			t.Fatalf("event %d, want %d", ev.Seq, next)
		}
		next++
		return ev.Type == protocol.SessionEventTypeItems && strings.Contains(itemText(ev.Items[len(ev.Items)-1]), "word29")
	})
	if c.subscribe(id, &protocol.Cursor{Epoch: "gone", Seq: 1}) == nil {
		t.Fatal("no snapshot for a cursor of another epoch")
	}
}

// A command is shown as omp reads it: while it runs, from its result, and again
// from the file after a restart.
func TestCommandView(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	if err := os.Mkdir(filepath.Join(h.cwd, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	command := "cd sub && if [ -f nope ]; then echo never; fi; sleep 2; ls nope 2>/dev/null"
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: "bash: " + command}, nil)

	var view protocol.ShellView
	find := func(text string) *protocol.ShellRow {
		for i, row := range view.Rows {
			line := ""
			for _, segment := range row.Segments {
				line += segment.Text
			}
			if strings.Contains(line, text) {
				return &view.Rows[i]
			}
		}
		t.Fatalf("no row with %q: %+v", text, view)
		return nil
	}
	var callID string
	for running := false; !running; {
		ev := c.wait("step", func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeTool && ev.Tool.Step > 0
		})
		callID = ev.Tool.ToolCallID
		c.must("session.command", protocol.CommandParams{SessionID: id, ToolCallID: callID}, &view)
		running = find("sleep 2").Active
	}
	if row := find("ls nope"); !row.Segments[0].Dim || row.Active {
		t.Fatalf("a step that did not start: %+v", row)
	}

	result := c.waitText(protocol.ItemKindToolResult, "")
	if result.ExitCode == nil || result.DurationMs < 2000 || strings.Contains(itemText(result), "[took") || strings.Contains(itemText(result), "[exit code") {
		t.Fatalf("result: %+v", result)
	}
	c.waitStatus(protocol.SessionStatusIdle)
	check := func() {
		t.Helper()
		view = protocol.ShellView{}
		c.must("session.command", protocol.CommandParams{SessionID: id, ToolCallID: callID}, &view)
		if view.Command != command || view.Cwd != "sub" {
			t.Fatalf("view: %+v", view)
		}
		find(`if is_file("nope")`)
		if row := find("sleep 2"); row.Active || row.Segments[0].Dim || row.Meta == "" {
			t.Fatalf("finished step: %+v", row)
		}
		if row := find("ls nope"); !strings.Contains(row.Meta, "exit") || !row.Failed && !row.Segments[0].Failed {
			t.Fatalf("failed step: %+v", row)
		}
	}
	check()
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	check()

	// What went on in the background is not followed, so nothing is shown as running.
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: `call: bash {"command":"echo tick; sleep 3","timeout":1}`}, nil)
	result = c.waitText(protocol.ItemKindToolResult, "")
	if result.Job == "" || strings.Contains(itemText(result), "[backgrounded") {
		t.Fatalf("background result: %+v", result)
	}
	c.waitText(protocol.ItemKindCustom, "")
	c.waitStatus(protocol.SessionStatusIdle)
	c.must("session.command", protocol.CommandParams{SessionID: id, ToolCallID: result.ToolCallID}, &view)
	if row := find("sleep 3"); row.Active {
		t.Fatalf("background step: %+v", row)
	}

	if err := c.call("session.command", protocol.CommandParams{SessionID: id, ToolCallID: "nope"}, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
		t.Fatalf("unknown call: %+v", err)
	}
}

func TestApproval(t *testing.T) {
	h := newHost(t, "tools:\n  approvalMode: always-ask\n")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "bash: echo ran > out.txt")
	request := c.waitRequest()
	if !request.Approval || request.Options[0].Label != "Approve" {
		t.Fatalf("request: %+v", request)
	}
	c.waitStatus(protocol.SessionStatusNeedsInput)
	c.ws.CloseNow()

	// The request outlives the connection, and only the first answer counts.
	one, _ := h.auth(c.credential)
	two := h.pair()
	for _, c := range []*client{one, two} {
		if snap := c.subscribe(id, nil); len(snap.Requests) != 1 || snap.Requests[0].ID != request.ID {
			t.Fatalf("requests after reconnect: %+v", snap.Requests)
		}
	}
	reply := protocol.AnswerParams{SessionID: id, RequestID: request.ID, Value: ptr("Approve")}
	one.must("session.answer", reply, nil)
	if err := two.call("session.answer", reply, nil); err == nil || err.Code != protocol.ErrorCodeAlreadyHandled {
		t.Fatalf("second answer: %v", err)
	}
	two.wait("request withdrawn", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeRequestDone && ev.RequestID == request.ID
	})
	two.waitStatus(protocol.SessionStatusIdle)
	if data, _ := os.ReadFile(filepath.Join(h.cwd, "out.txt")); string(data) != "ran\n" {
		t.Errorf("approved command wrote %q", data)
	}
}

func TestAskAndPlan(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, `ask: <form><label><input type="radio" name="db" value="a"> A</label><label><input type="radio" name="db" value="b"> B</label></form>`)
	request := c.waitRequest()
	if request.Kind != protocol.RequestKindForm || !strings.Contains(request.HTML, `name="db"`) {
		t.Fatalf("request: %+v", request)
	}
	c.must("session.answer", protocol.AnswerParams{
		SessionID: id, RequestID: request.ID, Data: map[string]json.RawMessage{"db": json.RawMessage(`"b"`)},
	}, nil)
	c.waitText(protocol.ItemKindToolResult, `"db":`)
	c.waitStatus(protocol.SessionStatusIdle)

	var result protocol.PromptResult
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: "/plan on"}, &result)
	if !result.Local || !c.subscribe(id, nil).State.PlanMode {
		t.Fatal("plan mode did not turn on")
	}
	c.prompt(id, "propose: Ship it")
	request = c.waitRequest()
	if !request.Approval || !strings.HasPrefix(request.Plan, "# Ship it") {
		t.Fatalf("plan approval: %+v", request)
	}
	c.must("session.answer", protocol.AnswerParams{SessionID: id, RequestID: request.ID, Value: &request.Options[0].Label}, nil)
	c.wait("plan mode off", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && !ev.State.PlanMode
	})
}

func TestForkMovesToNewSession(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "first")
	c.waitText(protocol.ItemKindAssistant, "echo: first")
	c.waitStatus(protocol.SessionStatusIdle)
	c.prompt(id, "second")
	c.waitText(protocol.ItemKindAssistant, "echo: second")
	c.waitStatus(protocol.SessionStatusIdle)

	var fork protocol.ForkResult
	c.must("session.fork", protocol.SessionParams{SessionID: id}, &fork)
	if fork.SessionID == "" || fork.SessionID == id {
		t.Fatalf("fork: %+v", fork)
	}
	moved := c.wait("move", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeMoved })
	if moved.NewSessionID != fork.SessionID || moved.Reason != protocol.MoveReasonCommand {
		t.Errorf("moved: %+v", moved)
	}
	if snap := c.subscribe(id, nil); snap.State.Running || len(snap.Page.Items) != 4 {
		t.Errorf("original after fork: running=%v items=%d", snap.State.Running, len(snap.Page.Items))
	}
	if snap := c.subscribe(fork.SessionID, nil); !snap.State.Running || len(snap.Page.Items) != 4 {
		t.Errorf("fork: running=%v items=%d", snap.State.Running, len(snap.Page.Items))
	}
}

// A fork at a reply ends with it, tool results included.
func TestForkAtReply(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	say := func(text string) {
		t.Helper()
		c.prompt(id, text)
		c.waitText(protocol.ItemKindAssistant, "echo: "+text)
		c.waitStatus(protocol.SessionStatusIdle)
	}
	say("first")
	say("second")
	items := c.subscribe(id, nil).Page.Items

	question := protocol.ForkParams{SessionID: id, ItemID: items[2].ID}
	if err := c.call("session.fork", question, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
		t.Fatalf("at a user message: %v", err)
	}
	c.prompt(id, "slow: 40")
	c.waitStatus(protocol.SessionStatusWorking)
	at := protocol.ForkParams{SessionID: id, ItemID: items[1].ID}
	if err := c.call("session.fork", at, nil); err == nil || err.Code != protocol.ErrorCodeSessionBusy {
		t.Fatalf("while busy: %v", err)
	}
	c.waitStatus(protocol.SessionStatusIdle)

	// omp starts for it.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	var fork protocol.ForkResult
	c.must("session.fork", at, &fork)
	if fork.SessionID == "" || fork.SessionID == id {
		t.Fatalf("fork: %+v", fork)
	}
	if left := c.subscribe(fork.SessionID, nil).Page.Items; len(left) != 2 || left[1].Blocks[0].Text != "echo: first" {
		t.Errorf("fork: %s", mustJSON(t, left))
	}
	if left := c.subscribe(id, nil).Page.Items; len(left) != 6 {
		t.Errorf("original after fork: %d items", len(left))
	}
	id = fork.SessionID
	say("other")

	// A reply that calls a tool keeps the result.
	c.prompt(id, "bash: echo kept")
	c.waitText(protocol.ItemKindToolResult, "kept")
	c.waitStatus(protocol.SessionStatusIdle)
	items = c.subscribe(id, nil).Page.Items
	result := slices.IndexFunc(items, func(item protocol.Item) bool { return item.Kind == protocol.ItemKindToolResult })
	c.must("session.fork", protocol.ForkParams{SessionID: id, ItemID: items[result-1].ID}, &fork)
	if left := c.subscribe(fork.SessionID, nil).Page.Items; len(left) != result+1 {
		t.Errorf("fork at a tool call: %s", mustJSON(t, left))
	}
}

func TestDelete(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	listed := func(id string) bool {
		var list protocol.SessionList
		c.must("sessions.watch", nil, &list)
		return slices.ContainsFunc(list.Sessions, func(row protocol.SessionSummary) bool { return row.ID == id })
	}
	remove := func(id, command string) string {
		t.Helper()
		c.prompt(id, command)
		moved := c.wait("move", func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeMoved && ev.SessionID == id
		})
		if moved.Reason != protocol.MoveReasonDeleted || moved.NewSessionID == "" || moved.NewSessionID == id {
			t.Fatalf("%s: moved = %+v", command, moved)
		}
		if err := c.call("session.subscribe", protocol.SubscribeParams{SessionID: id}, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
			t.Errorf("%s: opening the deleted session: %v", command, err)
		}
		if listed(id) {
			t.Errorf("%s: the deleted session is listed", command)
		}
		if snap := c.subscribe(moved.NewSessionID, nil); !snap.State.Running || len(snap.Page.Items) != 0 || snap.State.Cwd == "" {
			t.Errorf("%s: new session: %+v", command, snap)
		}
		return moved.NewSessionID
	}

	id := c.create(h.cwd)
	c.prompt(id, "first")
	c.waitText(protocol.ItemKindAssistant, "echo: first")
	c.waitStatus(protocol.SessionStatusIdle)
	if !listed(id) {
		t.Fatal("the session is not listed")
	}
	id = remove(id, "/delete")

	// In the middle of a turn, with a message queued.
	c.prompt(id, "slow: 500")
	c.wait("streamed text", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeDelta })
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: "later", FollowUp: true}, nil)
	id = remove(id, "/delete")

	// Without a message yet.
	id = remove(id, "/session delete")

	// Not running: only known by its file.
	c.prompt(id, "last")
	c.waitText(protocol.ItemKindAssistant, "echo: last")
	c.waitStatus(protocol.SessionStatusIdle)
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	id = remove(id, "/delete")

	running := func() bool {
		return exec.Command("pgrep", "-P", strconv.Itoa(os.Getpid()), "-f", "--", "--mode rpc-ui").Run() == nil
	}
	// From the menu nothing goes on, also when the session works or does not run.
	gone := func(id string) {
		t.Helper()
		c.must("session.delete", protocol.SessionParams{SessionID: id}, nil)
		moved := c.wait("move", func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeMoved && ev.SessionID == id
		})
		if moved.Reason != protocol.MoveReasonDeleted || moved.NewSessionID != "" {
			t.Errorf("deleted: moved = %+v", moved)
		}
		var list protocol.SessionList
		c.must("sessions.watch", nil, &list)
		if len(list.Sessions) != 0 {
			t.Errorf("list after deleting: %+v", list.Sessions)
		}
		if running() {
			t.Error("omp still runs")
		}
	}
	if !running() {
		t.Error("no omp process found")
	}
	c.prompt(id, "slow: 500")
	c.wait("streamed text", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeDelta })
	gone(id)

	id = c.create(h.cwd)
	c.prompt(id, "stopped")
	c.waitText(protocol.ItemKindAssistant, "echo: stopped")
	c.waitStatus(protocol.SessionStatusIdle)
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	gone(id)
}

func TestBtw(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	turn := func(what string, match func(protocol.BtwTurn) bool) protocol.BtwTopic {
		t.Helper()
		return *c.wait(what, func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeBtw && ev.Btw != nil && match(ev.Btw.Turns[len(ev.Btw.Turns)-1])
		}).Btw
	}
	ended := func(status protocol.BtwStatus) protocol.BtwTopic {
		t.Helper()
		return turn("side answer "+string(status), func(turn protocol.BtwTurn) bool { return turn.Status == status })
	}
	fails := func(method string, params any, message string) {
		t.Helper()
		if err := c.call(method, params, nil); err == nil || !strings.Contains(err.Message, message) {
			t.Errorf("%s: %v, want %q", method, err, message)
		}
	}
	history := func() []protocol.BtwTopic {
		t.Helper()
		var result protocol.BtwHistoryResult
		c.must("session.btw.history", protocol.SessionParams{SessionID: id}, &result)
		return result.Topics
	}

	// Before the first message.
	c.prompt(id, "/btw early")
	early := ended(protocol.BtwStatusComplete)
	if early.Turns[0].Answer != "echo: early" || early.Turns[0].Question != "early" {
		t.Fatalf("answer: %+v", early)
	}

	// During a turn, which goes on. The question may start on a new line.
	c.prompt(id, "slow: 60")
	c.wait("streamed text", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeDelta })
	c.prompt(id, "/btw\nslow: 10")
	answer := ""
	for answer == "" {
		answer = c.wait("streamed answer", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeBtwDelta }).Text
	}
	snap := c.subscribe(id, nil)
	if snap.Btw == nil || snap.Btw.Turns[0].Status != protocol.BtwStatusRunning || !strings.HasPrefix(snap.Btw.Turns[0].Answer, "word0") {
		t.Errorf("snapshot during the answer: %+v", snap.Btw)
	}
	fails("session.prompt", protocol.PromptParams{SessionID: id, Text: "/btw second"}, "still running")
	fails("session.btw.close", protocol.BtwParams{SessionID: id, TopicID: snap.Btw.ID}, "still running")
	fails("session.btw.open", protocol.BtwParams{SessionID: id, TopicID: early.ID}, "still running")
	topic := ended(protocol.BtwStatusComplete)
	if !strings.HasSuffix(strings.TrimSpace(topic.Turns[0].Answer), "word9") {
		t.Errorf("answer: %q", topic.Turns[0].Answer)
	}
	c.waitText(protocol.ItemKindAssistant, "word59")
	c.waitStatus(protocol.SessionStatusIdle)

	// A follow-up stays in the topic.
	c.must("session.btw.ask", protocol.BtwAskParams{SessionID: id, TopicID: topic.ID, Question: "more"}, nil)
	followed := ended(protocol.BtwStatusComplete)
	if followed.ID != topic.ID || len(followed.Turns) != 2 || followed.Turns[1].Answer != "echo: more" {
		t.Errorf("follow-up: %+v", followed)
	}

	c.prompt(id, "/btw slow: 500")
	running := ended(protocol.BtwStatusRunning)
	c.must("session.btw.cancel", protocol.BtwParams{SessionID: id, TopicID: running.ID}, nil)
	ended(protocol.BtwStatusCancelled)
	c.prompt(id, "/btw fail")
	if failed := ended(protocol.BtwStatusError); failed.Turns[0].Error == "" {
		t.Errorf("failed answer: %+v", failed)
	}

	// None of it is part of the conversation.
	for _, item := range c.subscribe(id, nil).Page.Items {
		if text := itemText(item); strings.Contains(text, "early") || strings.Contains(text, "more") {
			t.Errorf("side question in the transcript: %s", text)
		}
	}

	// The drafted message is sent once, and never as a command.
	c.prompt(id, "/btw inject: /compact now")
	drafted := ended(protocol.BtwStatusComplete)
	if drafted.Turns[0].Inject != "/compact now" {
		t.Fatalf("drafted message: %+v", drafted)
	}
	c.must("session.btw.send", protocol.BtwParams{SessionID: id, TopicID: drafted.ID}, nil)
	turn("sent mark", func(turn protocol.BtwTurn) bool { return turn.Sent })
	c.waitText(protocol.ItemKindAssistant, "echo: /compact now")
	c.waitStatus(protocol.SessionStatusIdle)
	fails("session.btw.send", protocol.BtwParams{SessionID: id, TopicID: drafted.ID}, "already sent")

	c.must("session.btw.close", protocol.BtwParams{SessionID: id, TopicID: drafted.ID}, nil)
	if snap := c.subscribe(id, nil); snap.Btw != nil {
		t.Errorf("closed side question: %+v", snap.Btw)
	}
	fails("session.prompt", protocol.PromptParams{SessionID: id, Text: "/btw "}, "Type a question")

	// One that is running when the process goes on in another session.
	c.prompt(id, "/btw slow: 500")
	c.wait("streamed answer", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeBtwDelta })
	var fork protocol.ForkResult
	c.must("session.fork", protocol.ForkParams{SessionID: id}, &fork)
	if btw := c.subscribe(id, nil).Btw; btw == nil || btw.Turns[0].Status != protocol.BtwStatusInterrupted {
		t.Errorf("left side question: %+v", btw)
	}
	if btw := c.subscribe(fork.SessionID, nil).Btw; btw != nil {
		t.Errorf("side question of another session: %+v", btw)
	}

	// The history outlives the daemon.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	topics := history()
	if len(topics) != 6 || topics[5].ID != early.ID || topics[0].Turns[0].Status != protocol.BtwStatusCancelled {
		t.Fatalf("history: %s", mustJSON(t, topics))
	}
	c.must("session.btw.open", protocol.BtwParams{SessionID: id, TopicID: topic.ID}, nil)
	if btw := c.subscribe(id, nil).Btw; btw == nil || len(btw.Turns) != 2 {
		t.Errorf("opened side question: %+v", btw)
	}
}

// readUntilRunning keeps reading the session while its omp process starts.
func (c *client) readUntilRunning(id string) {
	c.t.Helper()
	for start := time.Now(); !c.subscribe(id, nil).State.Running; {
		if time.Since(start) > 20*time.Second {
			c.t.Fatal("omp did not start")
		}
	}
}

// Going back to a message stays in the session: the message returns to the
// composer, and what followed it is a branch.
func TestRewind(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	say := func(text string) protocol.Item {
		t.Helper()
		c.prompt(id, text)
		item := c.waitText(protocol.ItemKindUser, text)
		c.waitText(protocol.ItemKindAssistant, "echo: "+text)
		c.waitStatus(protocol.SessionStatusIdle)
		return item
	}
	rewind := func(item protocol.Item, text string, left int) {
		t.Helper()
		var message protocol.RestoredMessage
		c.must("session.rewind", protocol.ItemParams{SessionID: id, ItemID: item.ID}, &message)
		if message.Text != text {
			t.Errorf("text = %q, want %q", message.Text, text)
		}
		c.wait("reset", func(ev protocol.SessionEvent) bool {
			if ev.Type == protocol.SessionEventTypeMoved {
				t.Fatalf("moved to %s", ev.NewSessionID)
			}
			return ev.Type == protocol.SessionEventTypeReset && len(ev.Page.Items) == left
		})
		if snap := c.subscribe(id, nil); !snap.State.Running || len(snap.Page.Items) != left {
			t.Errorf("rewound: running=%v items=%d", snap.State.Running, len(snap.Page.Items))
		}
	}
	first, second := say("first"), say("second")
	rewind(second, "second", 2)
	again := say("again")
	items := c.subscribe(id, nil).Page.Items
	if len(items) != 4 || !slices.Equal(items[2].Branches, []string{second.ID, again.ID}) {
		t.Fatalf("after going on: %s", mustJSON(t, items))
	}

	// omp starts for it, and the first message can be taken back too.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	rewind(first, "first", 0)
	other := say("other")
	items = c.subscribe(id, nil).Page.Items
	if len(items) != 2 || !slices.Equal(items[0].Branches, []string{first.ID, other.ID}) {
		t.Fatalf("after starting over: %s", mustJSON(t, items))
	}

	reply := protocol.ItemParams{SessionID: id, ItemID: items[1].ID}
	if err := c.call("session.rewind", reply, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
		t.Fatalf("to a reply: %v", err)
	}
	c.prompt(id, "slow: 40")
	c.waitStatus(protocol.SessionStatusWorking)
	busy := protocol.ItemParams{SessionID: id, ItemID: other.ID}
	if err := c.call("session.rewind", busy, nil); err == nil || err.Code != protocol.ErrorCodeSessionBusy {
		t.Fatalf("while busy: %v", err)
	}
	c.waitStatus(protocol.SessionStatusIdle)
}

func TestReopenKeepsBranch(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "old")
	old := c.waitText(protocol.ItemKindUser, "old")
	c.waitText(protocol.ItemKindAssistant, "echo: old")
	c.waitStatus(protocol.SessionStatusIdle)
	h.stop()

	// The model is gone, and the file ends on another branch.
	files, _ := filepath.Glob(filepath.Join(h.agentDir, "sessions", "*", "*"+id+".jsonl"))
	if len(files) != 1 {
		t.Fatalf("session files: %v", files)
	}
	data, _ := os.ReadFile(files[0])
	text := strings.NewReplacer(`"fake/one"`, `"gone/one"`, `"provider":"fake"`, `"provider":"gone"`).Replace(string(data))
	text += `{"type":"message","id":"edited01","parentId":null,"timestamp":"2026-12-29T00:00:00.000Z",` +
		`"message":{"role":"user","content":"edited","timestamp":1}}` + "\n" +
		`{"type":"model_change","id":"edited02","parentId":"edited01","timestamp":"2026-12-29T00:00:00.000Z","model":"gone/one"}` + "\n"
	if err := os.WriteFile(files[0], []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	h.start()

	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	c.must("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	prompt := protocol.PromptParams{SessionID: id, Text: "more"}
	if err := c.call("session.prompt", prompt, nil); err == nil || err.Code != protocol.ErrorCodeModelUnavailable {
		t.Fatalf("prompt with a missing model: %v", err)
	}
	viewer, _ := h.auth(c.credential)
	c.send("session.setModel", protocol.SetModelParams{SessionID: id, Provider: "fake", ModelID: "two"})
	viewer.readUntilRunning(id)
	c.must("session.prompt", prompt, nil)
	c.waitText(protocol.ItemKindAssistant, "echo: more")
	items := c.subscribe(id, nil).Page.Items
	if len(items) != 4 || items[0].ID != old.ID {
		t.Fatalf("after reopening: %s", mustJSON(t, items))
	}
}

func TestSwitchBranch(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	say := func(text string) protocol.Item {
		t.Helper()
		c.prompt(id, text)
		item := c.waitText(protocol.ItemKindUser, text)
		c.waitText(protocol.ItemKindAssistant, "echo: "+text)
		c.waitStatus(protocol.SessionStatusIdle)
		return item
	}
	shown := func() string {
		t.Helper()
		var out []string
		for _, item := range c.subscribe(id, nil).Page.Items {
			if item.Kind == protocol.ItemKindUser {
				out = append(out, strings.TrimSpace(itemText(item)))
			}
		}
		return strings.Join(out, " ")
	}
	say("root")
	old := say("old")
	h.stop()

	// Another branch, as an edit in omp's terminal UI leaves it.
	files, _ := filepath.Glob(filepath.Join(h.agentDir, "sessions", "*", "*"+id+".jsonl"))
	if len(files) != 1 {
		t.Fatalf("session files: %v", files)
	}
	data, _ := os.ReadFile(files[0])
	var parent string
	for line := range strings.Lines(string(data)) {
		var entry struct{ ID, ParentID string }
		if json.Unmarshal([]byte(line), &entry) == nil && entry.ID == old.ID {
			parent = entry.ParentID
		}
	}
	edited := `{"type":"message","id":"edited01","parentId":"` + parent + `","timestamp":"2026-12-29T00:00:00.000Z",` +
		`"message":{"role":"user","content":"edited","timestamp":1}}` + "\n"
	if err := os.WriteFile(files[0], append(data, edited...), 0o600); err != nil {
		t.Fatal(err)
	}
	h.start()
	c, _ = h.auth(c.credential)
	if got := shown(); got != "root edited" {
		t.Fatalf("before: %s", got)
	}

	// Looking at a branch starts no process.
	c.must("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	snap := c.subscribe(id, nil)
	if snap.State.Running || shown() != "root old" {
		t.Fatalf("switched without a process: running=%v, %s", snap.State.Running, shown())
	}
	if got := snap.Page.Items[2].Branches; len(got) != 2 || got[0] != old.ID || got[1] != "edited01" {
		t.Fatalf("branches: %v", got)
	}
	// The process goes on from the branch that is shown, even when the session is
	// read while omp starts and writes to the file.
	viewer, _ := h.auth(c.credential)
	c.send("session.prompt", protocol.PromptParams{SessionID: id, Text: "more"})
	viewer.readUntilRunning(id)
	c.waitText(protocol.ItemKindAssistant, "echo: more")
	c.waitStatus(protocol.SessionStatusIdle)
	if got := shown(); got != "root old more" {
		t.Fatalf("after a prompt: %s", got)
	}

	// A message without a reply is shown although omp stays before it.
	c.must("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: "edited01"}, nil)
	if got := shown(); got != "root edited" {
		t.Fatalf("switched with a process: %s", got)
	}
	var taken protocol.RestoredMessage
	c.must("session.rewind", protocol.ItemParams{SessionID: id, ItemID: "edited01"}, &taken)
	if got := shown(); got != "root" || taken.Text != "edited" {
		t.Fatalf("took back %q: %s", taken.Text, got)
	}
	c.must("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: old.ID}, nil)
	if got := shown(); got != "root old more" {
		t.Fatalf("switched back: %s", got)
	}

	c.prompt(id, "slow: 40")
	c.waitStatus(protocol.SessionStatusWorking)
	err := c.call("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: "edited01"}, nil)
	if err == nil || err.Code != protocol.ErrorCodeSessionBusy {
		t.Fatalf("while busy: %v", err)
	}
	c.waitStatus(protocol.SessionStatusIdle)
	if err := c.call("session.switchBranch", protocol.ItemParams{SessionID: id, ItemID: "nope"}, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
		t.Fatalf("unknown item: %v", err)
	}
}

func TestInterruptedSessionContinues(t *testing.T) {
	h := newHost(t, "tools:\n  approvalMode: always-ask\n")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "bash: echo one")
	c.waitRequest()
	h.stop()
	h.start()

	c, _ = h.auth(c.credential)
	if snap := c.subscribe(id, nil); snap.State.Status != protocol.SessionStatusInterrupted || len(snap.Requests) != 0 {
		t.Fatalf("after the daemon stopped: %+v", snap.State)
	}
	c.must("session.resume", protocol.SessionParams{SessionID: id}, nil)
	// omp tells the model to go on, or runs the turn again when it ended before it had
	// recorded the call that nobody approved.
	ev := c.wait("continuation", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeRequest ||
			ev.Type == protocol.SessionEventTypeItems && ev.Items[0].Kind == protocol.ItemKindContinue
	})
	if ev.Request != nil {
		c.must("session.answer", protocol.AnswerParams{SessionID: id, RequestID: ev.Request.ID, Value: ptr("Approve")}, nil)
		c.waitText(protocol.ItemKindAssistant, "tool said")
	}
	c.waitStatus(protocol.SessionStatusIdle)
}

// restartDaemon replaces the daemon but not the supervisor.
func (h *host) restartDaemon(crash bool) {
	h.t.Helper()
	if crash {
		// Nothing more is saved.
		h.processes.Close()
	}
	h.stopDaemon()
	h.start()
}

func TestDaemonRestartKeepsSessions(t *testing.T) {
	for name, crash := range map[string]bool{"restart": false, "crash": true} {
		t.Run(name, func(t *testing.T) {
			h := newHost(t, "tools:\n  approvalMode: always-ask\n")
			c := h.pair()
			writing, asking, draft := c.create(h.cwd), c.create(h.cwd), c.create(h.cwd)
			c.prompt(asking, "bash: echo approved")
			request := c.waitRequest()
			c.prompt(writing, "slow: 80")
			c.wait("text", func(ev protocol.SessionEvent) bool {
				return ev.SessionID == writing && ev.Type == protocol.SessionEventTypeDelta
			})

			for range 2 {
				h.restartDaemon(crash)
				c, _ = h.auth(c.credential)
				if snap := c.subscribe(asking, nil); snap.State.Status != protocol.SessionStatusNeedsInput ||
					len(snap.Requests) != 1 || snap.Requests[0].ID != request.ID {
					t.Fatalf("asking session after a restart: %+v, requests %+v", snap.State, snap.Requests)
				}
			}
			if snap := c.subscribe(draft, nil); !snap.State.Running {
				t.Error("the draft lost its process")
			}
			snap := c.subscribe(writing, nil)
			if snap.State.Status != protocol.SessionStatusWorking || snap.Live == nil {
				t.Fatalf("writing session after a restart: %+v, live %v", snap.State, snap.Live)
			}
			text := snap.Live.Blocks[0].Text
			var final string
			c.wait("the reply", func(ev protocol.SessionEvent) bool {
				if ev.SessionID != writing {
					return false
				}
				if ev.Type == protocol.SessionEventTypeDelta {
					text += ev.Text
				}
				for _, item := range ev.Items {
					if item.Kind == protocol.ItemKindAssistant {
						final = item.Blocks[0].Text
					}
				}
				return final != ""
			})
			if text != final {
				t.Errorf("streamed over two restarts:\n%q\nwant\n%q", text, final)
			}

			c.must("session.answer", protocol.AnswerParams{SessionID: asking, RequestID: request.ID, Value: ptr("Approve")}, nil)
			c.waitText(protocol.ItemKindAssistant, "tool said")
			c.waitStatus(protocol.SessionStatusIdle)
			h.restartDaemon(crash)
			c, _ = h.auth(c.credential)
			if snap := c.subscribe(asking, nil); snap.State.Status != protocol.SessionStatusIdle || !snap.State.Running || len(snap.Requests) != 0 {
				t.Errorf("answered session after a restart: %+v, requests %+v", snap.State, snap.Requests)
			}
			c.prompt(asking, "again")
			c.waitText(protocol.ItemKindAssistant, "echo: again")
		})
	}
}

func TestDaemonRestartKeepsTools(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "bash: echo first; sleep 3; echo second")
	tool := c.wait("output", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeTool && strings.Contains(ev.Tool.Text, "first")
	}).Tool
	h.restartDaemon(false)
	c, _ = h.auth(c.credential)
	snap := c.subscribe(id, nil)
	if len(snap.Tools) != 1 || snap.Tools[0].StartedAt != tool.StartedAt || !strings.Contains(snap.Tools[0].Text, "first") {
		t.Fatalf("running tools after a restart: %+v, before: %+v", snap.Tools, tool)
	}
	c.waitText(protocol.ItemKindAssistant, "second")
	c.waitStatus(protocol.SessionStatusIdle)
}

func TestDaemonRestartKeepsBtw(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "/btw slow: 60")
	c.wait("answer", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeBtwDelta })
	h.restartDaemon(true)
	c, _ = h.auth(c.credential)
	if snap := c.subscribe(id, nil); snap.Btw == nil {
		t.Fatal("the side question is gone")
	}
	c.wait("the end of the answer", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeBtw && ev.Btw.Turns[0].Status == protocol.BtwStatusComplete
	})
}

func TestMissingModel(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "hello")
	c.waitText(protocol.ItemKindAssistant, "echo: hello")
	c.waitStatus(protocol.SessionStatusIdle)
	h.stop()

	files, _ := filepath.Glob(filepath.Join(h.agentDir, "sessions", "*", "*"+id+".jsonl"))
	if len(files) != 1 {
		t.Fatalf("session files: %v", files)
	}
	data, _ := os.ReadFile(files[0])
	text := strings.NewReplacer(`"fake/one"`, `"gone/one"`, `"provider":"fake"`, `"provider":"gone"`).Replace(string(data))
	if err := os.WriteFile(files[0], []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	h.start()

	c, _ = h.auth(c.credential)
	c.subscribe(id, nil)
	prompt := protocol.PromptParams{SessionID: id, Text: "more"}
	if err := c.call("session.prompt", prompt, nil); err == nil || err.Code != protocol.ErrorCodeModelUnavailable {
		t.Fatalf("prompt with a missing model: %v", err)
	}
	var models protocol.ModelsResult
	c.must("session.models", protocol.ModelsParams{SessionID: id}, &models)
	if len(models.Rows) == 0 || models.Rows[0].Window != 100000 {
		t.Fatalf("models to choose from: %+v", models)
	}
	c.must("session.models", protocol.ModelsParams{SessionID: id, Provider: "fake"}, &models)
	if models.Total != 2 || len(models.Rows) != 2 {
		t.Errorf("models of the provider: %+v", models)
	}
	c.must("session.setModel", protocol.SetModelParams{SessionID: id, Provider: "fake", ModelID: "two"}, nil)
	c.must("session.prompt", prompt, nil)
	if item := c.waitText(protocol.ItemKindAssistant, "echo: more"); item.Model != "two" {
		t.Errorf("model = %q", item.Model)
	}
}

func TestSessionInUseElsewhere(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "hello")
	c.waitText(protocol.ItemKindAssistant, "echo: hello")
	c.waitStatus(protocol.SessionStatusIdle)
	credential := c.credential
	h.stop()

	other := exec.Command("omp", "--mode", "rpc-ui", "--session-id", id)
	other.Dir, other.Env = h.cwd, append(os.Environ(), "PI_CODING_AGENT_DIR="+h.agentDir)
	stdin, _ := other.StdinPipe()
	stdout, _ := other.StdoutPipe()
	if err := other.Start(); err != nil {
		t.Fatal(err)
	}
	defer other.Wait()
	defer stdin.Close()
	if _, err := stdout.Read(make([]byte, 1)); err != nil {
		t.Fatal(err)
	}
	go func() { _, _ = stdout.Read(make([]byte, 1<<20)) }()

	h.start()
	c, _ = h.auth(credential)
	if snap := c.subscribe(id, nil); len(snap.Page.Items) != 2 {
		t.Fatalf("history while in use: %d items", len(snap.Page.Items))
	}
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: id, Text: "x"}, nil); err == nil || err.Code != protocol.ErrorCodeSessionInUse {
		t.Fatalf("prompt while in use: %v", err)
	}
}

// The list tells how long the turn takes, from its own message on.
func TestListedTurn(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	listed := func() protocol.SessionSummary {
		t.Helper()
		var list protocol.SessionList
		c.must("sessions.watch", nil, &list)
		at := slices.IndexFunc(list.Sessions, func(s protocol.SessionSummary) bool { return s.ID == id })
		if at < 0 {
			t.Fatal("the session is not listed")
		}
		return list.Sessions[at]
	}
	c.say(id, "hello")
	if row := listed(); row.TurnStartedAt != 0 {
		t.Errorf("after the turn: %+v", row)
	}
	c.prompt(id, "bash: sleep 2")
	started := c.waitText(protocol.ItemKindUser, "sleep").Turn.StartedAt
	c.wait("the command", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeTool })
	if row := listed(); row.Status != protocol.SessionStatusWorking || row.TurnStartedAt != started {
		t.Errorf("during the turn: %+v, want the start %d", row, started)
	}
	c.waitStatus(protocol.SessionStatusIdle)
	if row := listed(); row.TurnStartedAt != 0 {
		t.Errorf("after the second turn: %+v", row)
	}
}

func TestImages(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
	send := func(text string, followUp bool) {
		t.Helper()
		var up protocol.UploadResult
		c.must("upload.begin", protocol.UploadParams{Size: len(png), Mime: "image/png"}, &up)
		frame := binary.BigEndian.AppendUint32([]byte{protocol.BinaryUpload}, up.UploadID)
		if err := c.ws.Write(t.Context(), websocket.MessageBinary, append(frame, png...)); err != nil {
			t.Fatal(err)
		}
		c.must("upload.finish", protocol.UploadFinishParams(up), nil)
		c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: text, Uploads: []uint32{up.UploadID}, FollowUp: followUp}, nil)
	}
	send("look", false)
	item := c.waitText(protocol.ItemKindUser, "look")
	c.waitText(protocol.ItemKindAssistant, "echo: look")
	c.waitStatus(protocol.SessionStatusIdle)
	at := -1
	for i, block := range item.Blocks {
		if block.Type == protocol.BlockTypeImage {
			at = i
		}
	}
	if at < 0 {
		t.Fatalf("no image in %+v", item)
	}
	var blob protocol.BlobResult
	c.must("blob.get", protocol.BlobParams{SessionID: id, Ref: item.Blocks[at].Ref}, &blob)
	for len(c.binary) < blob.Size {
		if _, err := c.read(); err != nil {
			t.Fatal(err)
		}
	}
	if !strings.HasPrefix(blob.Mime, "image/") {
		t.Errorf("mime = %q", blob.Mime)
	}
	// Only images can be read by path.
	if err := c.call("blob.get", protocol.BlobParams{SessionID: id, Path: "../agent/models.yml"}, nil); err == nil {
		t.Error("read a file that is no image")
	}

	// A message gone back to keeps its image.
	var taken protocol.RestoredMessage
	c.must("session.rewind", protocol.ItemParams{SessionID: id, ItemID: item.ID}, &taken)
	if len(taken.Images) != 1 || !strings.HasPrefix(taken.Images[0].Mime, "image/") || taken.Images[0].Data == "" {
		t.Errorf("took back %d images", len(taken.Images))
	}

	// A queued message taken back by an interruption keeps its image.
	c.prompt(id, "slow: 100")
	c.waitStatus(protocol.SessionStatusWorking)
	// omp accepts a message before it is in the queue.
	queue := func() {
		t.Helper()
		send("later", true)
		c.wait("queue", func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeState && len(ev.State.Queue.FollowUp) == 1
		})
	}
	queue()
	var dequeued protocol.DequeueResult
	c.must("session.queue.remove", protocol.QueueParams{SessionID: id, Message: "later", Queue: "followUp"}, &dequeued)
	if len(dequeued.Images) != 1 || dequeued.Images[0].Data == "" {
		t.Errorf("dequeued %d images", len(dequeued.Images))
	}
	queue()
	var aborted protocol.AbortResult
	c.must("session.abort", protocol.SessionParams{SessionID: id}, &aborted)
	if len(aborted.Restored) != 1 || len(aborted.Restored[0].Images) != 1 || aborted.Restored[0].Images[0].Data == "" {
		t.Errorf("restored %d messages without their image", len(aborted.Restored))
	}
}

func TestClearAndList(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "before")
	c.waitText(protocol.ItemKindAssistant, "echo: before")
	c.waitStatus(protocol.SessionStatusIdle)
	c.prompt(id, "/clear")
	c.prompt(id, "after")
	c.waitText(protocol.ItemKindAssistant, "echo: after")
	c.waitStatus(protocol.SessionStatusIdle)

	page := c.subscribe(id, nil).Page
	if page.Items[0].Kind != protocol.ItemKindClear || !page.HasMore {
		t.Fatalf("page after /clear starts with %q, more=%v", page.Items[0].Kind, page.HasMore)
	}
	var older protocol.Page
	c.must("session.history", protocol.HistoryParams{SessionID: id, Before: page.Items[0].ID}, &older)
	if len(older.Items) != 2 || older.HasMore {
		t.Fatalf("older page: %+v", older)
	}

	var list protocol.SessionList
	c.must("sessions.watch", nil, &list)
	// omp may shorten the directory, as /private/var to /var on macOS.
	if len(list.Sessions) != 1 || list.Sessions[0].ID != id || !strings.HasSuffix(h.cwd, list.Sessions[0].Cwd) || !list.Sessions[0].Unread {
		t.Fatalf("list: %+v", list)
	}
	update := func(p protocol.SessionUpdateParams, done func(protocol.SessionSummary) bool) {
		t.Helper()
		p.SessionID = id
		c.must("sessions.update", p, nil)
		for {
			a, err := c.read()
			if err != nil {
				t.Fatal(err)
			}
			if a.Event != "sessions" {
				continue
			}
			var change protocol.SessionListChange
			_ = json.Unmarshal(a.Data, &change)
			if len(change.Upserts) == 1 && done(change.Upserts[0]) {
				return
			}
		}
	}
	update(protocol.SessionUpdateParams{Read: ptr(true), Archived: ptr(true)}, func(s protocol.SessionSummary) bool { return s.Archived && !s.Unread })
	update(protocol.SessionUpdateParams{Read: ptr(false)}, func(s protocol.SessionSummary) bool { return s.Unread })
	update(protocol.SessionUpdateParams{Read: ptr(true)}, func(s protocol.SessionSummary) bool { return !s.Unread })

	// omp appends to the file when its process exits; that is no activity and nothing new to read.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	var after protocol.SessionList
	c.must("sessions.watch", nil, &after)
	if len(after.Sessions) != 1 || after.Sessions[0].ModifiedAt != list.Sessions[0].ModifiedAt || after.Sessions[0].Unread {
		t.Fatalf("list after the process exited: %+v", after)
	}
}

func TestIntent(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	state := func(what string, match func(*protocol.SessionState) bool) {
		t.Helper()
		c.wait(what, func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeState && match(ev.State)
		})
	}
	c.prompt(id, `call: bash {"i":"Waiting a moment: for a test","command":"sleep 1; echo `+strings.Repeat("x", 200)+`"}`)
	state("intent", func(s *protocol.SessionState) bool { return s.Intent == "Waiting a moment" })
	c.wait("the call to start", func(ev protocol.SessionEvent) bool {
		if ev.Type == protocol.SessionEventTypeState && ev.State.Intent == "" {
			t.Fatal("the intent was dropped")
		}
		return ev.Type == protocol.SessionEventTypeTool
	})
	if s := h.pair().subscribe(id, nil); s.State.Intent != "Waiting a moment" {
		t.Fatalf("intent after connecting: %q", s.State.Intent)
	}
	// It stays while the model goes on after the call, until the reply is there.
	c.wait("the reply to start", func(ev protocol.SessionEvent) bool {
		if ev.Type == protocol.SessionEventTypeState && ev.State.Intent == "" {
			t.Fatal("the intent was dropped before the reply")
		}
		return ev.Type == protocol.SessionEventTypeLive && ev.Live != nil
	})
	state("no intent", func(s *protocol.SessionState) bool { return s.Intent == "" })
	c.waitStatus(protocol.SessionStatusIdle)

	// Thoughts between calls keep it, until the next call names another.
	c.prompt(id, "steps: 2")
	state("the first step", func(s *protocol.SessionState) bool { return s.Intent == "Counting to 10" })
	c.waitText(protocol.ItemKindToolResult, "10")
	c.wait("thoughts", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeBlock && ev.Block.Type == protocol.BlockTypeThinking
	})
	if s := h.pair().subscribe(id, nil); s.State.Intent != "Counting to 10" {
		t.Fatalf("intent while thinking: %q", s.State.Intent)
	}
	state("the second step", func(s *protocol.SessionState) bool { return s.Intent == "Counting to 20" })
	c.waitStatus(protocol.SessionStatusIdle)
}

func TestIntentTurnedOff(t *testing.T) {
	h := newHost(t, "tools:\n  intentTracing: false\n")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "steps: 1")
	c.wait("the end", func(ev protocol.SessionEvent) bool {
		if ev.Type == protocol.SessionEventTypeState && ev.State.Intent != "" {
			t.Fatalf("intent although the user turned it off: %q", ev.State.Intent)
		}
		return ev.Type == protocol.SessionEventTypeState && ev.State.Status == protocol.SessionStatusIdle
	})
}

func TestRate(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "slow: 200")
	c.wait("a rate while the reply streams", func(ev protocol.SessionEvent) bool {
		if ev.Type == protocol.SessionEventTypeState && ev.State.Status == protocol.SessionStatusIdle {
			t.Fatal("the reply ended without a rate")
		}
		return ev.Type == protocol.SessionEventTypeRate && ev.Rate > 0
	})
	if s := h.pair().subscribe(id, nil); s.Rate <= 0 {
		t.Fatalf("rate after connecting: %v", s.Rate)
	}
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	if s := c.subscribe(id, nil); s.Rate != 0 {
		t.Fatalf("rate without a process: %v", s.Rate)
	}
}

func TestWaitForAgents(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	waiting := func(line string) {
		t.Helper()
		c.wait(line, func(ev protocol.SessionEvent) bool {
			if ev.Type == protocol.SessionEventTypeState && ev.State.Status == protocol.SessionStatusIdle {
				t.Fatalf("the session went idle, waiting for %q", line)
			}
			return ev.Type == protocol.SessionEventTypeState && strings.HasPrefix(ev.State.Intent, line)
		})
	}
	c.prompt(id, `call: task {"i":"Delegating","context":"x","tasks":[`+
		`{"name":"Short","task":"slow: 20","solutionSpace":"x"},{"name":"Long","task":"slow: 600","solutionSpace":"x"}]}`)
	// Agents are listed too, as they start and end.
	waiting("Waiting for 2 background jobs: Short, Long")
	if s := h.pair().subscribe(id, nil); s.State.Status != protocol.SessionStatusWorking || !strings.HasPrefix(s.State.Intent, "Waiting for 2") {
		t.Fatalf("after connecting: %s, %q", s.State.Status, s.State.Intent)
	}
	// The result of the first starts a turn, then the wait goes on.
	waiting("Waiting for background job Long")

	c.must("session.abort", protocol.SessionParams{SessionID: id}, nil)
	if s := c.waitStatus(protocol.SessionStatusIdle); s.Intent != "" {
		t.Fatalf("intent after stopping: %q", s.Intent)
	}
}

func TestWaitForAdvisor(t *testing.T) {
	h := newHost(t, "  advisor: fake/one\nadvisor:\n  enabled: true\n")
	advisors := "advisors:\n  - name: Critic\n    syncBacklog: strict\n"
	if err := os.WriteFile(filepath.Join(h.agentDir, "WATCHDOG.yml"), []byte(advisors), 0o600); err != nil {
		t.Fatal(err)
	}
	c := h.pair()
	id := c.create(h.cwd)
	intent := func(line string) {
		t.Helper()
		c.wait(line, func(ev protocol.SessionEvent) bool {
			return ev.Type == protocol.SessionEventTypeState && ev.State.Intent == line
		})
	}
	c.prompt(id, `call: bash {"i":"Saying hi","command":"echo hi"}`)
	intent("Saying hi")
	intent("Waiting for review by advisor Critic")
	// The line from before the review is back.
	intent("Saying hi")
	c.waitStatus(protocol.SessionStatusIdle)
}

func TestAdvisorStatus(t *testing.T) {
	h := newHost(t, "  advisor: broken/one\nadvisor:\n  enabled: true\n")
	var healthy atomic.Bool
	fake := fakemodel.Handler()
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if healthy.Load() {
			fake.ServeHTTP(w, r)
		} else {
			http.Error(w, `{"error":{"message":"scripted failure"}}`, http.StatusBadRequest)
		}
	}))
	t.Cleanup(model.Close)
	file, err := os.OpenFile(filepath.Join(h.agentDir, "models.yml"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := fmt.Fprintf(file, "  broken:\n    baseUrl: %s/v1\n    apiKey: fake\n    api: openai-completions\n    models:\n    - id: one\n      contextWindow: 100000\n      maxTokens: 4096\n", model.URL); err != nil {
		t.Fatal(err)
	}
	c := h.pair()
	id := c.create(h.cwd)
	status := func(want protocol.AdvisorStatus) {
		t.Helper()
		c.wait("advisor "+string(want), func(ev protocol.SessionEvent) bool {
			if ev.Type != protocol.SessionEventTypeState {
				return false
			}
			if want == "" {
				return len(ev.State.Advisors) == 0
			}
			return len(ev.State.Advisors) == 1 && ev.State.Advisors[0].Status == want
		})
	}
	advisors := c.subscribe(id, nil).State.Advisors
	if len(advisors) != 1 || advisors[0].Status != protocol.AdvisorStatusRunning || advisors[0].Model == nil || advisors[0].Model.Provider != "broken" {
		t.Fatalf("advisors at the start: %+v", advisors)
	}
	c.prompt(id, "hello")
	status(protocol.AdvisorStatusError)
	healthy.Store(true)
	c.prompt(id, "again")
	status(protocol.AdvisorStatusRunning)
	c.prompt(id, "/advisor off")
	status("")
	c.prompt(id, "/advisor on")
	status(protocol.AdvisorStatusRunning)
}

func TestPredictions(t *testing.T) {
	h := newHost(t, "composer:\n  predictionAlternatives: true\n")
	c := h.pair()
	id := c.create(h.cwd)
	predicted := func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && slices.Equal(ev.State.Predictions, fakemodel.Predictions)
	}

	// Asked for during the turn, it waits for the end.
	c.prompt(id, "slow: 10")
	c.waitStatus(protocol.SessionStatusWorking)
	c.must("session.predict", protocol.SessionParams{SessionID: id}, nil)
	c.wait("predictions", predicted)

	// A new message voids them.
	c.prompt(id, "next")
	c.waitText(protocol.ItemKindAssistant, "echo: next")
	if state := c.waitStatus(protocol.SessionStatusIdle); state.Predictions != nil {
		t.Errorf("old predictions stayed: %q", state.Predictions)
	}
	c.must("session.predict", protocol.SessionParams{SessionID: id}, nil)
	c.wait("new predictions", predicted)

	var commands protocol.CommandsResult
	c.must("session.commands", protocol.SessionParams{SessionID: id}, &commands)
	if slices.ContainsFunc(commands.Commands, func(command protocol.SlashCommand) bool { return command.Name == omp.PredictCommand }) {
		t.Error("the internal command is listed")
	}

	// They come back from the file, without starting omp.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	if state := c.subscribe(id, nil).State; state.Running || !slices.Equal(state.Predictions, fakemodel.Predictions) {
		t.Errorf("state from file: running %v, predictions %q", state.Running, state.Predictions)
	}
}

func TestPredictionsOff(t *testing.T) {
	h := newHost(t, "composer:\n  predictions: false\n")
	c := h.pair()
	id := c.create(h.cwd)
	for _, text := range []string{"one", "two"} {
		c.prompt(id, text)
		c.waitText(protocol.ItemKindAssistant, "echo: "+text)
		c.waitStatus(protocol.SessionStatusIdle)
		c.must("session.predict", protocol.SessionParams{SessionID: id}, nil)
	}
	time.Sleep(time.Second)
	if state := c.subscribe(id, nil).State; state.Predictions != nil {
		t.Errorf("predictions = %q", state.Predictions)
	}
}

func TestPredictWord(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	var word protocol.PredictWordResult
	c.must("session.predictWord", protocol.PredictWordParams{SessionID: id, Text: "说明 🙂 please impl"}, &word)
	if word.Suffix == "" {
		t.Error("no completion")
	}
	c.must("session.acceptWord", protocol.AcceptWordParams{SessionID: id, Text: "说明 🙂 please impl", Suffix: word.Suffix}, nil)
	c.must("session.predictWord", protocol.PredictWordParams{SessionID: id, Text: "/tmp/impl"}, &word)
	if word.Suffix != "" {
		t.Errorf("completed a path with %q", word.Suffix)
	}
}

// Closing the tab of a draft stops its omp process at once, also one that is
// still starting; losing the connection or another viewer keeps it.
func TestCloseDraft(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	create := func() string {
		t.Helper()
		var created protocol.SessionParams
		c.must("session.create", protocol.CreateParams{Cwd: h.cwd}, &created)
		c.subscribe(created.SessionID, nil)
		return created.SessionID
	}
	alive := func(id string) bool { return exec.Command("pgrep", "-f", "--", "--session-id "+id).Run() == nil }
	gone := func(id string) {
		t.Helper()
		for start := time.Now(); alive(id); time.Sleep(20 * time.Millisecond) {
			if time.Since(start) > 10*time.Second {
				t.Fatal("omp still runs")
			}
		}
	}
	closeTab := func(c *client, id string) {
		t.Helper()
		c.must("session.unsubscribe", protocol.SessionParams{SessionID: id}, nil)
	}

	id := create()
	c.readUntilRunning(id)
	other, err := h.auth(c.credential)
	if err != nil {
		t.Fatal(err)
	}
	other.subscribe(id, nil)
	closeTab(c, id)
	time.Sleep(300 * time.Millisecond)
	if !alive(id) {
		t.Fatal("stopped while another client shows it")
	}
	other.ws.CloseNow()
	time.Sleep(300 * time.Millisecond)
	if !alive(id) {
		t.Fatal("stopped by a lost connection")
	}
	c.subscribe(id, nil)
	closeTab(c, id)
	gone(id)

	// It can be opened again, also while the process is ending.
	c.subscribe(id, nil)
	c.readUntilRunning(id)
	closeTab(c, id)
	c.subscribe(id, nil)
	time.Sleep(time.Second)
	c.readUntilRunning(id)

	starting := create()
	for start := time.Now(); !alive(starting) && time.Since(start) < 10*time.Second; {
		time.Sleep(5 * time.Millisecond)
	}
	closeTab(c, starting)
	gone(starting)

	// A session with messages keeps its process until it is idle for long.
	c.prompt(id, "first")
	c.waitText(protocol.ItemKindAssistant, "echo: first")
	closeTab(c, id)
	time.Sleep(300 * time.Millisecond)
	if !alive(id) {
		t.Error("closing a conversation stopped it")
	}
}

func TestSubagents(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	var agents map[string]protocol.Subagent
	agent := func(what, name string, match func(protocol.Subagent) bool) protocol.Subagent {
		t.Helper()
		if a, ok := agents[name]; ok && match(a) {
			return a
		}
		c.wait(what, func(ev protocol.SessionEvent) bool {
			for _, a := range ev.Agents {
				agents[a.ID] = a
			}
			return match(agents[name])
		})
		return agents[name]
	}
	agents = map[string]protocol.Subagent{}
	status := func(want protocol.SubagentStatus) func(protocol.Subagent) bool {
		return func(a protocol.Subagent) bool { return a.Status == want }
	}
	c.prompt(id, `call: task {"i":"Delegating","context":"x","tasks":[`+
		`{"name":"Short","task":"bash: echo from the agent","solutionSpace":"x"},{"name":"Long","task":"slow: 2000","solutionSpace":"x"}]}`)
	running := agent("Long running", "Long", status(protocol.SubagentStatusRunning))
	short := agent("Short done", "Short", status(protocol.SubagentStatusCompleted))
	// omp names the tasks with a model.
	if short.Task != fakemodel.Title || short.Agent != "task" || short.ToolCallID == "" || short.Tools == 0 || short.EndedAt < short.StartedAt {
		t.Errorf("finished subagent: %+v", short)
	}

	// Its conversation is a session of its own, which only shows it.
	own := id + "/Short"
	snap := c.subscribe(own, nil)
	if snap.State.Subagent == nil || snap.State.Subagent.ID != "Short" || snap.State.Status != protocol.SessionStatusIdle {
		t.Errorf("state of the conversation: %+v", snap.State)
	}
	if !slices.ContainsFunc(snap.Page.Items, func(item protocol.Item) bool {
		return item.Kind == protocol.ItemKindToolResult && strings.Contains(itemText(item), "from the agent")
	}) {
		t.Errorf("conversation: %+v", snap.Page.Items)
	}
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: own, Text: "hi"}, nil); err == nil {
		t.Error("a message to a finished subagent was taken")
	}
	for _, name := range []string{"Nobody", "../x", ""} {
		if err := c.call("session.subscribe", protocol.SubscribeParams{SessionID: id + "/" + name}, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
			t.Errorf("conversation of %q: %v", name, err)
		}
	}
	var list protocol.SessionList
	c.must("sessions.watch", struct{}{}, &list)
	if len(list.Sessions) != 1 {
		t.Errorf("listed sessions: %+v", list.Sessions)
	}

	// A restarted daemon knows them, and that one still runs.
	h.restartDaemon(false)
	c, _ = h.auth(c.credential)
	agents = map[string]protocol.Subagent{}
	for _, a := range c.subscribe(id, nil).Agents {
		agents[a.ID] = a
	}
	if len(agents) != 2 || agents["Short"] != short || agents["Long"].Status != running.Status || agents["Long"].StartedAt != running.StartedAt {
		t.Fatalf("after a restart: %+v", agents)
	}

	if state := c.subscribe(id+"/Long", nil).State; state.Status != protocol.SessionStatusWorking {
		t.Errorf("state of a running subagent: %+v", state)
	}
	c.must("session.agent.stop", protocol.AgentParams{SessionID: id, AgentID: "Long"}, nil)
	c.wait("the end in its own conversation", func(ev protocol.SessionEvent) bool {
		for _, a := range ev.Agents {
			agents[a.ID] = a
		}
		return ev.SessionID == id+"/Long" && ev.State != nil && ev.State.Status == protocol.SessionStatusAborted
	})
	agent("Long stopped", "Long", status(protocol.SubagentStatusAborted))
	if err := c.call("session.agent.stop", protocol.AgentParams{SessionID: id, AgentID: "Long"}, nil); err == nil {
		t.Error("stopped twice")
	}

	// They come back from the files, without starting omp.
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	snap = c.subscribe(id, nil)
	if snap.State.Running || len(snap.Agents) != 2 {
		t.Fatalf("from the files: running %v, %+v", snap.State.Running, snap.Agents)
	}
	for _, a := range snap.Agents {
		if want := agents[a.ID]; a.Status != want.Status || a.Agent != want.Agent || a.Task == "" || a.ToolCallID != want.ToolCallID {
			t.Errorf("from the files: %+v, before: %+v", a, want)
		}
	}
}

func TestBackgroundJobs(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, `call: bash {"i":"Serving files","command":"(sleep 1; echo started; sleep 60) &"}`)
	jobs := func(what string, match func(protocol.Job) bool) protocol.Job {
		t.Helper()
		var found protocol.Job
		c.wait(what, func(ev protocol.SessionEvent) bool {
			for _, job := range ev.Jobs {
				if match(job) {
					found = job
					return true
				}
			}
			return false
		})
		return found
	}
	job := jobs("the job's output", func(job protocol.Job) bool { return strings.Contains(job.Output, "started") })
	if job.Status != protocol.JobStatusRunning || job.Kind != "bash" || !strings.Contains(job.Command, "sleep 60") || job.StartedAt == 0 {
		t.Errorf("running job: %+v", job)
	}
	h.restartDaemon(false)
	c, _ = h.auth(c.credential)
	if snap := c.subscribe(id, nil); len(snap.Jobs) != 1 || snap.Jobs[0] != job {
		t.Fatalf("jobs after a restart: %+v, before: %+v", snap.Jobs, job)
	}
	c.must("session.job.stop", protocol.JobParams{SessionID: id, JobID: job.ID}, nil)
	jobs("the end", func(ended protocol.Job) bool {
		return ended.ID == job.ID && ended.Status == protocol.JobStatusCancelled && ended.EndedAt > 0
	})
	if err := c.call("session.job.stop", protocol.JobParams{SessionID: id, JobID: job.ID}, nil); err == nil {
		t.Error("stopped twice")
	}
	var commands protocol.CommandsResult
	c.must("session.commands", protocol.SessionParams{SessionID: id}, &commands)
	if slices.ContainsFunc(commands.Commands, func(command protocol.SlashCommand) bool { return command.Name == omp.StopJobCommand }) {
		t.Error("the internal command is listed")
	}
}

func TestWaitNamesJobs(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, `call: bash {"i":"Serving files","command":"(sleep 6; echo started) &"}`)
	c.waitStatus(protocol.SessionStatusIdle)
	c.prompt(id, `call: wait {"i":"Waiting for files"}`)
	run := c.wait("what the wait is for", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeTool && len(ev.Tool.WaitsFor) > 0
	}).Tool
	job := run.WaitsFor[0]
	if len(run.WaitsFor) != 1 || job.Title != "Serving files" || job.Kind != "bash" || job.Status != protocol.JobStatusRunning ||
		!strings.Contains(job.Command, "sleep 6") || job.StartedAt == 0 || job.DurationMs != 0 {
		t.Errorf("running wait: %+v", run)
	}
	h.restartDaemon(false)
	c, _ = h.auth(c.credential)
	if snap := c.subscribe(id, nil); len(snap.Tools) != 1 || !slices.Equal(snap.Tools[0].WaitsFor, run.WaitsFor) {
		t.Errorf("after a restart: %+v, before: %+v", snap.Tools, run)
	}
	var result protocol.Item
	c.wait("the result", func(ev protocol.SessionEvent) bool {
		for _, item := range ev.Items {
			if item.ToolName == "wait" {
				result = item
				return true
			}
		}
		return false
	})
	if len(result.WaitsFor) != 1 || result.WaitsFor[0].ID != job.ID || result.WaitsFor[0].Title != job.Title || result.WaitsFor[0].DurationMs == 0 {
		t.Errorf("result: %+v", result)
	}
}

func (c *client) waitShell(what string, match func(protocol.Shell) bool) protocol.Shell {
	c.t.Helper()
	return *c.wait(what, func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeShell && match(*ev.Shell)
	}).Shell
}

func (c *client) waitShellItem(command string) protocol.Item {
	c.t.Helper()
	var found protocol.Item
	c.wait("the record of "+command, func(ev protocol.SessionEvent) bool {
		for _, item := range ev.Items {
			if item.Kind == protocol.ItemKindShell && item.Label == command {
				found = item
				return true
			}
		}
		return false
	})
	return found
}

func TestShell(t *testing.T) {
	t.Setenv("SHELL", "/bin/bash")
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	shown := func(id string) (labels []string) {
		for _, item := range c.subscribe(id, nil).Page.Items {
			labels = append(labels, string(item.Kind)+" "+item.Label)
		}
		return labels
	}

	// The first thing in a session, with what only a shell and what JSON has to quote.
	const command = "printf '%s\n' \"a b\" | tr a-z A-Z\nexit 3"
	c.prompt(id, " !"+command)
	item := c.waitShellItem(command)
	if text := itemText(item); strings.TrimSpace(text) != "A B" || item.ExitCode == nil || *item.ExitCode != 3 || item.Excluded || item.Cancelled {
		t.Errorf("recorded command: %+v, output %q", item, text)
	}
	c.wait("the end", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeShellEnd })
	var list protocol.SessionList
	c.must("sessions.watch", struct{}{}, &list)
	if at := slices.IndexFunc(list.Sessions, func(s protocol.SessionSummary) bool { return s.ID == id }); at < 0 {
		t.Error("a session with only a command is not listed")
	}

	// Output shows while it runs, and a new daemon still knows it.
	c.prompt(id, "!!echo first; sleep 30; echo second")
	run := c.waitShell("output", func(run protocol.Shell) bool { return strings.Contains(run.Output, "first") })
	if !run.Excluded || run.EndedAt != 0 || run.StartedAt == 0 {
		t.Errorf("running command: %+v", run)
	}
	if err := c.call("session.prompt", protocol.PromptParams{SessionID: id, Text: "!ls"}, nil); err == nil || !strings.Contains(err.Message, "already running") {
		t.Errorf("a second command: %v", err)
	}
	if err := c.call("session.openTerminal", protocol.OpenTerminalParams{SessionID: id, Cols: 80, Rows: 24}, nil); err == nil || err.Code != protocol.ErrorCodeSessionBusy {
		t.Errorf("opened the terminal UI while a command runs: %v", err)
	}
	h.restartDaemon(true)
	c, _ = h.auth(c.credential)
	if snap := c.subscribe(id, nil); len(snap.Shells) != 1 || snap.Shells[0].ID != run.ID {
		t.Fatalf("commands after a restart: %+v", snap.Shells)
	}
	c.must("session.shell.stop", protocol.SessionParams{SessionID: id}, nil)
	item = c.waitShellItem("echo first; sleep 30; echo second")
	if !item.Cancelled || !item.Excluded || !strings.Contains(itemText(item), "first") || strings.Contains(itemText(item), "second") {
		t.Errorf("stopped command: %+v", item)
	}
	c.wait("the end", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeShellEnd })

	// Beside a turn, it is recorded after it without another message.
	c.prompt(id, "bash: sleep 2")
	c.wait("the tool", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeTool })
	c.prompt(id, "!echo beside")
	c.waitShell("its end", func(run protocol.Shell) bool { return run.EndedAt > 0 && strings.Contains(run.Output, "beside") })
	if snap := c.subscribe(id, nil); len(snap.Shells) != 1 || snap.State.Status != protocol.SessionStatusWorking {
		t.Errorf("during the turn: %+v, %s", snap.Shells, snap.State.Status)
	}
	c.prompt(id, "!cd sub")
	c.wait("the refusal", func(ev protocol.SessionEvent) bool {
		return ev.Notice != nil && strings.Contains(ev.Notice.Text, "changing directories")
	})
	c.waitText(protocol.ItemKindAssistant, "tool said")
	c.waitShellItem("echo beside")
	c.wait("the end", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeShellEnd })

	// cd takes the session along.
	if err := os.Mkdir(filepath.Join(h.cwd, "sub dir"), 0o700); err != nil {
		t.Fatal(err)
	}
	c.prompt(id, "!cd 'sub dir'")
	c.wait("the move", func(ev protocol.SessionEvent) bool {
		return ev.Notice != nil && strings.HasPrefix(ev.Notice.Text, "Moved to ") && strings.HasSuffix(ev.Notice.Text, "project/sub dir.")
	})
	c.prompt(id, "!pwd")
	if text := itemText(c.waitShellItem("pwd")); !strings.Contains(text, "sub dir") {
		t.Errorf("directory after cd: %q", text)
	}

	// Without a command it is a message.
	c.prompt(id, "!")
	c.waitText(protocol.ItemKindAssistant, "echo: !")
	before := shown(id)
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	if after := shown(id); !slices.Equal(after, before) {
		t.Errorf("after a stop:\n%q\nbefore\n%q", after, before)
	}
}

// zsh gets a terminal, though RPC mode turns those of the agent off.
func TestShellTerminal(t *testing.T) {
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("zsh is not installed")
	}
	t.Setenv("SHELL", zsh)
	// Without a file of the user, zsh asks how to set one up; the compinit of Ubuntu
	// asks about directories that others may write.
	config := t.TempDir()
	if err := os.WriteFile(filepath.Join(config, ".zshenv"), []byte("skip_global_compinit=1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ZDOTDIR", config)
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.must("session.prompt", protocol.PromptParams{SessionID: id, Text: "!stty size; echo PTY=$PI_NO_PTY", Columns: 50}, nil)
	if text := itemText(c.waitShellItem("stty size; echo PTY=$PI_NO_PTY")); !strings.Contains(text, "40 50") {
		t.Errorf("size of the terminal: %q", text)
	}
	c.prompt(id, "bash: echo no pty: $PI_NO_PTY")
	c.waitText(protocol.ItemKindAssistant, "no pty: 1")
}

func TestShellFirstInSession(t *testing.T) {
	t.Setenv("SHELL", "/bin/bash")
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "!!echo only")
	c.waitShellItem("echo only")
	c.wait("the end", func(ev protocol.SessionEvent) bool { return ev.Type == protocol.SessionEventTypeShellEnd })
	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	if items := c.subscribe(id, nil).Page.Items; len(items) != 1 || !items[0].Excluded {
		t.Errorf("after a stop: %+v", items)
	}
	var list protocol.SessionList
	c.must("sessions.watch", struct{}{}, &list)
	if len(list.Sessions) != 1 || list.Sessions[0].Preview != "!!echo only" {
		t.Errorf("listed: %+v", list.Sessions)
	}
}

// ownDaemon gives the test a daemon of omp apart from the user's. The result
// finds its processes: the daemon first, then the services in dir.
func ownDaemon(t *testing.T) func(dir string) []int {
	t.Helper()
	runtime, err := os.MkdirTemp("/tmp", "pastai-omp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(runtime) })
	t.Setenv("OMP_DAEMON_DIR", runtime)
	t.Setenv("OMP_DAEMON_TCP", "")
	t.Setenv("OMP_DAEMON_IDLE_GRACE_MS", "500")
	return func(dir string) []int {
		// It does not start the daemon.
		cmd := exec.Command("omp", "ps", "--json", "--dir", dir)
		cmd.Env = append(os.Environ(), "OMP_DAEMON_DIR="+runtime)
		out, err := cmd.Output()
		var report struct {
			Daemon *struct {
				PID int `json:"pid"`
			} `json:"daemon"`
			Reports []struct {
				Units []struct {
					PIDs []int `json:"pids"`
				} `json:"units"`
			} `json:"reports"`
		}
		if err == nil {
			err = json.Unmarshal(out, &report)
		}
		if err != nil {
			t.Errorf("list the processes of omp's daemon: %v", err)
		}
		if report.Daemon == nil {
			return nil
		}
		pids := []int{report.Daemon.PID}
		for _, r := range report.Reports {
			for _, unit := range r.Units {
				pids = append(pids, unit.PIDs...)
			}
		}
		return pids
	}
}

// ends reports whether a process is gone in time.
func ends(pid int, within time.Duration) bool {
	for deadline := time.Now().Add(within); syscall.Kill(pid, 0) == nil; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			return false
		}
	}
	return true
}

// A named service belongs to the directory and to omp's own daemon.
func TestServices(t *testing.T) {
	processes := ownDaemon(t)
	h := newHost(t, "")
	name := "pastai-test-" + strings.ToLower(store.RandomID()[:8])
	t.Cleanup(func() {
		// With omp stopped nothing can start the service any more.
		h.stop()
		pids := processes(h.cwd)
		if len(pids) > 0 {
			// It stops its services.
			_ = syscall.Kill(pids[0], syscall.SIGTERM)
		}
		for _, pid := range pids {
			if !ends(pid, 10*time.Second) {
				t.Errorf("process %d did not end", pid)
				_ = syscall.Kill(pid, syscall.SIGKILL)
			}
		}
	})
	c := h.pair()
	other := filepath.Join(h.data, "other")
	if err := os.Mkdir(other, 0o700); err != nil {
		t.Fatal(err)
	}
	id, second, elsewhere := c.create(h.cwd), c.create(h.cwd), c.create(other)
	const command = "echo started; until [ -e go ]; do sleep 0.1; done; echo more; sleep 300"
	c.prompt(id, `call: bash {"i":"Serving","name":"`+name+`","command":"`+command+`"}`)
	live := func(service protocol.Service) bool {
		return service.Status == protocol.ServiceStatusRunning || service.Status == protocol.ServiceStatusReady
	}
	listed := func(what, session string, match func(protocol.Service) bool) protocol.Service {
		t.Helper()
		ev := c.wait(what, func(ev protocol.SessionEvent) bool {
			if ev.SessionID == elsewhere && len(ev.Services) > 0 {
				t.Errorf("services of another directory: %+v", ev.Services)
			}
			return ev.SessionID == session && len(ev.Services) == 1 && match(ev.Services[0])
		})
		return ev.Services[0]
	}
	service := listed("the service", id, live)
	if service.Name != name || service.Command != command || service.Owner != id || service.StartedAt == 0 || service.EndedAt != 0 {
		t.Errorf("running service: %+v", service)
	}
	foreign := service
	foreign.Other = true
	if snap := c.subscribe(second, nil); len(snap.Services) != 1 || snap.Services[0] != foreign {
		t.Errorf("services of a second session: %+v", snap.Services)
	}
	if snap := c.subscribe(elsewhere, nil); len(snap.Services) != 0 {
		t.Errorf("services of another directory: %+v", snap.Services)
	}
	params := protocol.ServiceParams{SessionID: id, ServiceID: service.ID}
	logs := func() protocol.ServiceLogsResult {
		t.Helper()
		var result protocol.ServiceLogsResult
		c.must("session.service.logs", params, &result)
		if !strings.Contains(result.Text, "started") || strings.Contains(result.Text, name) {
			t.Errorf("logs: %q", result.Text)
		}
		return result
	}
	// Waits for the first output.
	c.must("session.service.logs", protocol.ServiceLogsParams{SessionID: id, ServiceID: service.ID, Cursor: ptr(int64(0))}, nil)
	before := logs()
	if strings.Contains(before.Text, "more") {
		t.Errorf("logs before there is more: %q", before.Text)
	}
	more := time.AfterFunc(300*time.Millisecond, func() { _ = os.WriteFile(filepath.Join(h.cwd, "go"), nil, 0o600) })
	defer more.Stop()
	var after protocol.ServiceLogsResult
	c.must("session.service.logs", protocol.ServiceLogsParams{SessionID: id, ServiceID: service.ID, Cursor: &before.Cursor}, &after)
	if !strings.Contains(after.Text, "more") || after.Cursor <= before.Cursor {
		t.Errorf("logs followed from %+v: %+v", before, after)
	}
	for _, method := range []string{"session.service.logs", "session.service.stop"} {
		for _, params := range []protocol.ServiceParams{{SessionID: id, ServiceID: "unknown"}, {SessionID: elsewhere, ServiceID: service.ID}} {
			if err := c.call(method, params, nil); err == nil || err.Code != protocol.ErrorCodeNotFound {
				t.Errorf("%s of an unknown service: %v", method, err)
			}
		}
	}
	// A fork goes on with the conversation, and with its services.
	c.waitStatus(protocol.SessionStatusIdle)
	var fork protocol.ForkResult
	c.must("session.fork", protocol.ForkParams{SessionID: id}, &fork)
	for _, session := range []string{id, fork.SessionID} {
		if snap := c.subscribe(session, nil); len(snap.Services) != 1 || snap.Services[0] != service {
			t.Errorf("services of %s after a fork of %s: %+v", session, id, snap.Services)
		}
	}

	h.stop()
	h.start()
	c, _ = h.auth(c.credential)
	stopped := func() {
		t.Helper()
		if c.subscribe(id, nil).State.Running {
			t.Error("omp was started")
		}
	}
	stopped()
	if again := listed("the service after a restart", id, live); again != service {
		t.Errorf("service after a restart: %+v, before: %+v", again, service)
	}
	logs()
	stopped()

	pids := processes(h.cwd)
	if len(pids) != 2 {
		t.Fatalf("omp's daemon and the service: %v", pids)
	}
	c.must("session.service.stop", params, nil)
	// The list has the end before the answer.
	if !slices.ContainsFunc(c.events, func(ev protocol.SessionEvent) bool {
		return ev.SessionID == id && len(ev.Services) == 1 && ev.Services[0].EndedAt > 0
	}) {
		t.Error("the list was not updated with the stop")
	}
	ended := listed("the end", id, func(service protocol.Service) bool { return service.EndedAt > 0 })
	if ended.ID != service.ID || ended.Status != protocol.ServiceStatusExited || ended.ExitCode != 0 {
		t.Errorf("stopped service: %+v", ended)
	}
	logs()
	if err := c.call("session.service.stop", params, nil); err == nil || err.Code != protocol.ErrorCodeBadRequest {
		t.Errorf("stopped twice: %v", err)
	}
	stopped()

	// omp's daemon stays for those who watch, and only for them.
	if ends(pids[0], 2*time.Second) {
		t.Error("omp's daemon exited while a client watches")
	}
	c.ws.CloseNow()
	if !ends(pids[0], 15*time.Second) {
		t.Error("omp's daemon did not exit after the last client left")
	}
}

func TestFilesAndChanges(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	if err := os.WriteFile(filepath.Join(h.cwd, "a.txt"), []byte("one\r\ntwo\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	status := func() protocol.GitStatus {
		var status protocol.GitStatus
		c.must("git.status", protocol.GitStatusParams{Cwd: h.cwd}, &status)
		return status
	}
	if status().Repository {
		t.Error("a repository before git init")
	}
	for _, args := range [][]string{
		{"init", "-q"}, {"add", "a.txt"}, {"-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "first"},
	} {
		if out, err := exec.Command("git", append([]string{"-C", h.cwd}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}

	var list protocol.FileListResult
	c.must("files.list", protocol.FileParams{Cwd: h.cwd}, &list)
	if len(list.Entries) != 1 || list.Entries[0].Name != "a.txt" {
		t.Errorf("list: %+v", list)
	}
	var found protocol.FileSearchResult
	c.must("files.search", protocol.FileSearchParams{Cwd: h.cwd, Query: "atxt"}, &found)
	if !slices.Equal(found.Paths, []string{"a.txt"}) {
		t.Errorf("search: %+v", found)
	}

	var content protocol.FileContent
	c.must("files.read", protocol.FileReadParams{Cwd: h.cwd, Path: "a.txt"}, &content)
	write := protocol.FileWriteParams{Cwd: h.cwd, Path: "a.txt", Text: "one\n2\n", Revision: content.Revision, CRLF: content.CRLF}
	c.must("files.write", write, nil)
	if data, _ := os.ReadFile(filepath.Join(h.cwd, "a.txt")); string(data) != "one\r\n2\r\n" {
		t.Errorf("written: %q", data)
	}
	// Based on what was there before.
	if err := c.call("files.write", write, nil); err == nil || err.Code != protocol.ErrorCodeFileChanged {
		t.Errorf("second write: %+v", err)
	}
	if got := status(); len(got.Changes) != 1 || got.Changes[0].Path != "a.txt" || got.Changes[0].Added != 1 {
		t.Errorf("status: %+v", got)
	}
	var diff protocol.GitDiff
	c.must("git.diff", protocol.GitDiffParams{Cwd: h.cwd, Path: "a.txt"}, &diff)
	// Whether it has the CR depends on core.autocrlf.
	if !strings.Contains(strings.ReplaceAll(diff.Patch, "\r", ""), "-two\n+2\n") {
		t.Errorf("diff: %q", diff.Patch)
	}

	image := []byte("\x89PNG\r\n\x1a\n")
	if err := os.WriteFile(filepath.Join(h.cwd, "b.png"), image, 0o600); err != nil {
		t.Fatal(err)
	}
	var blob protocol.BlobResult
	c.must("files.image", protocol.FileParams{Cwd: h.cwd, Path: "b.png"}, &blob)
	for len(c.binary) < blob.Size {
		if _, err := c.read(); err != nil {
			t.Fatal(err)
		}
	}
	if blob.Mime != "image/png" || !slices.Equal(c.binary, image) {
		t.Errorf("image: %+v, %q", blob, c.binary)
	}

	stranger := h.dial()
	if err := stranger.call("files.list", protocol.FileParams{Cwd: h.cwd}, nil); err == nil || err.Code != protocol.ErrorCodeUnauthorized {
		t.Errorf("before auth: %+v", err)
	}
}

// waitsForReset has omp wait for a quota longer than the cap of 1 second for other waits.
const waitsForReset = "retry:\n  maxDelayMs: 1000\n  waitForUsageReset: true\n"

func (c *client) waitRetry(id string) protocol.Retry {
	c.t.Helper()
	ev := c.wait("a retry", func(ev protocol.SessionEvent) bool {
		return ev.SessionID == id && ev.Type == protocol.SessionEventTypeState && ev.State.Retry != nil
	})
	if ev.State.Status != protocol.SessionStatusWorking {
		c.t.Fatalf("status during the wait: %q", ev.State.Status)
	}
	return *ev.State.Retry
}

func TestWaitForUsageReset(t *testing.T) {
	h := newHost(t, waitsForReset)
	c := h.pair()
	id := c.create(h.cwd)
	start := time.Now()
	c.prompt(id, "limit: 6")
	retry := c.waitRetry(id)
	if in := time.UnixMilli(retry.At).Sub(start); in < 5*time.Second || in > 9*time.Second ||
		!retry.UsageLimit || retry.Attempt != 1 || !strings.Contains(retry.Error, "usage limit") {
		t.Fatalf("retry in %v: %+v", in, retry)
	}
	for _, crash := range []bool{false, true} {
		h.restartDaemon(crash)
		c, _ = h.auth(c.credential)
		if s := c.subscribe(id, nil).State; s.Retry == nil || *s.Retry != retry || s.Status != protocol.SessionStatusWorking {
			t.Fatalf("after a restart (crash %v): %+v", crash, s)
		}
	}
	// A message sent meanwhile is kept for later.
	c.prompt(id, "and then")
	c.waitText(protocol.ItemKindAssistant, "echo: ")
	if time.Since(start) < 6*time.Second {
		t.Error("omp did not wait")
	}
	if s := c.waitStatus(protocol.SessionStatusIdle); s.Retry != nil {
		t.Errorf("retry after the turn: %+v", s.Retry)
	}
	var said []string
	for _, item := range c.subscribe(id, nil).Page.Items {
		if item.Kind == protocol.ItemKindUser {
			said = append(said, strings.TrimSpace(itemText(item)))
		}
	}
	if !slices.Equal(said, []string{"limit: 6", "and then"}) {
		t.Errorf("messages: %q", said)
	}
}

func TestAbortUsageResetWait(t *testing.T) {
	h := newHost(t, waitsForReset)
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "limit: 3600")
	c.waitRetry(id)
	c.must("session.abort", protocol.SessionParams{SessionID: id}, nil)
	c.wait("the end of the wait", func(ev protocol.SessionEvent) bool {
		return ev.Type == protocol.SessionEventTypeState && ev.State.Retry == nil && ev.State.Status != protocol.SessionStatusWorking
	})
	c.prompt(id, "hello")
	c.waitText(protocol.ItemKindAssistant, "echo: hello")
}

func TestUsageLimitWithoutWait(t *testing.T) {
	h := newHost(t, "retry:\n  maxDelayMs: 1000\n")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "limit: 3600")
	s := c.waitStatus(protocol.SessionStatusError)
	if s.Retry != nil {
		t.Errorf("retry: %+v", s.Retry)
	}
}

func TestRetryAfterFailure(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, "busy: 4")
	if retry := c.waitRetry(id); retry.UsageLimit || retry.MaxAttempts != 10 || !strings.Contains(retry.Error, "server is overloaded") {
		t.Errorf("retry: %+v", retry)
	}
	c.waitText(protocol.ItemKindAssistant, "echo: busy")
	if s := c.waitStatus(protocol.SessionStatusIdle); s.Retry != nil {
		t.Errorf("retry after the turn: %+v", s.Retry)
	}
}

func TestSubagentWaitsForUsageReset(t *testing.T) {
	h := newHost(t, waitsForReset)
	c := h.pair()
	id := c.create(h.cwd)
	c.prompt(id, `call: task {"i":"Delegating","context":"x","tasks":[{"name":"Short","task":"limit: 5","solutionSpace":"x"}]}`)
	agent := func(what string, match func(protocol.Subagent) bool) {
		t.Helper()
		c.wait(what, func(ev protocol.SessionEvent) bool { return slices.ContainsFunc(ev.Agents, match) })
	}
	agent("the wait", func(a protocol.Subagent) bool {
		return a.Retry != nil && a.Retry.At > time.Now().UnixMilli() && a.Retry.Attempt == 1
	})
	if s := c.subscribe(id+"/Short", nil).State; s.Retry == nil || s.Status != protocol.SessionStatusWorking {
		t.Errorf("state of its conversation: %+v", s)
	}
	agent("its end", func(a protocol.Subagent) bool {
		return a.Status == protocol.SubagentStatusCompleted && a.Retry == nil
	})
}
