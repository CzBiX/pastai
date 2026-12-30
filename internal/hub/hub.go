// Package hub runs sessions: it owns the omp processes, keeps a live snapshot of
// every open session and publishes what changes to subscribed clients.
package hub

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/omp"
	"pastai/internal/protocol"
	"pastai/internal/store"
	"pastai/internal/supervisor"
	"pastai/internal/terminal"
)

const (
	pollInterval = 2 * time.Second
	// forgetAfter drops a session nobody watches from memory.
	forgetAfter = 5 * time.Minute
	// forgetDraftAfter is the same for a session that exists only in memory.
	forgetDraftAfter = 24 * time.Hour
	// leaseInterval is how often ownership by other omp processes is rechecked.
	leaseInterval = time.Minute
	leaseWindow   = 24 * time.Hour
	// leaseLinger is how long the lease of a process that ended is waited for.
	leaseLinger = 5 * time.Second
	leaseRetry  = 100 * time.Millisecond
)

type Config struct {
	// Omp is the omp executable.
	Omp string
	// Env is the environment of omp processes.
	Env []string
	// Processes runs the omp processes. The hub closes it, so whatever else uses it
	// has to close before the hub.
	Processes *supervisor.Client
	// Terminals runs omp's terminal UI.
	Terminals *terminal.Manager
	Dirs      omp.Dirs
	Store     *store.Store
	// Data is the directory for files of the daemon.
	Data string
	// IdleTimeout stops the process of a settled session.
	IdleTimeout time.Duration
	Log         *slog.Logger
}

// Subscriber receives events; Send must not block.
type Subscriber interface {
	Send(event string, data json.RawMessage)
}

type Hub struct {
	cfg    Config
	lister *omp.Lister
	shell  *omp.ShellEngine
	// extension is the file omp processes load; empty when it could not be written.
	extension string
	kick      chan struct{}
	ctx       context.Context
	cancel    context.CancelFunc
	done      chan struct{}
	services  *services
	// following are the goroutines that follow terminal UIs.
	following sync.WaitGroup
	// committing keeps two clients from starting omp commit at the same time.
	committing sync.Mutex

	mu       sync.Mutex
	sessions map[string]*Session
	watchers map[Subscriber]bool
	// closing refuses new processes during shutdown.
	closing bool

	// The published list, and the file of every known session (folded ones too).
	list       map[string]protocol.SessionSummary
	workspaces []protocol.Workspace
	paths      map[string]string

	leaseKey string
	leasedAt time.Time
	held     map[string]bool
}

func New(cfg Config) *Hub {
	ctx, cancel := context.WithCancel(context.Background())
	h := &Hub{
		cfg: cfg, lister: omp.NewLister(cfg.Dirs), shell: omp.NewShellEngine(cfg.Omp, cfg.Env), kick: make(chan struct{}, 1),
		ctx: ctx, cancel: cancel, done: make(chan struct{}), services: newServices(defaultServiceTimes),
		sessions: map[string]*Session{}, watchers: map[Subscriber]bool{},
		list: map[string]protocol.SessionSummary{}, paths: map[string]string{}, held: map[string]bool{},
	}
	if path, err := omp.WriteExtension(cfg.Data); err != nil {
		cfg.Log.Warn("write the omp extension, next messages are not predicted", "err", err)
	} else {
		h.extension = path
	}
	h.restore()
	h.refresh()
	h.restoreTerminals()
	go h.loop()
	go h.followServices()
	return h
}

// Close leaves the omp processes to the next hub.
func (h *Hub) Close() {
	h.mu.Lock()
	h.closing = true
	sessions := slices.Collect(maps.Values(h.sessions))
	h.mu.Unlock()
	var saving, ending sync.WaitGroup
	for _, s := range sessions {
		s.mu.Lock()
		p := s.proc
		s.mu.Unlock()
		if p != nil {
			saving.Go(p.release)
			ending.Go(func() { <-p.finished })
		}
	}
	saving.Wait()
	h.cancel()
	<-h.done
	<-h.services.done
	h.following.Wait()
	h.cfg.Processes.Close()
	ending.Wait()
	h.shell.Close()
}

func (h *Hub) loop() {
	defer close(h.done)
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-h.ctx.Done():
			return
		case <-ticker.C:
			h.maintain()
			h.mu.Lock()
			watched := len(h.watchers) > 0
			h.mu.Unlock()
			if watched {
				h.refresh()
			}
		case <-h.kick:
			// Let a burst of status changes settle into one list update.
			time.Sleep(50 * time.Millisecond)
			h.refresh()
		}
	}
}

// touch schedules a list update.
func (h *Hub) touch() {
	select {
	case h.kick <- struct{}{}:
	default:
	}
}

// maintain follows files other processes write, stops idle processes and
// forgets unused sessions.
func (h *Hub) maintain() {
	h.mu.Lock()
	sessions := slices.Collect(maps.Values(h.sessions))
	h.mu.Unlock()
	for _, s := range sessions {
		if s.maintain(h.cfg.IdleTimeout) {
			h.mu.Lock()
			if s.unused() {
				delete(h.sessions, s.id)
			}
			h.mu.Unlock()
		}
	}
}

// Watch subscribes to list changes and returns the current list.
func (h *Hub) Watch(sub Subscriber, reply func(protocol.SessionList)) {
	h.refresh()
	h.mu.Lock()
	defer h.mu.Unlock()
	h.watchers[sub] = true
	list := protocol.SessionList{Workspaces: h.workspaces, Sessions: slices.Collect(maps.Values(h.list))}
	if list.Sessions == nil {
		list.Sessions = []protocol.SessionSummary{}
	}
	if list.Workspaces == nil {
		list.Workspaces = []protocol.Workspace{}
	}
	reply(list)
}

// Drop removes a subscriber from everything.
func (h *Hub) Drop(sub Subscriber) {
	h.mu.Lock()
	delete(h.watchers, sub)
	sessions := slices.Collect(maps.Values(h.sessions))
	h.mu.Unlock()
	for _, s := range sessions {
		s.Unsubscribe(sub)
	}
}

func summaryStatus(status omp.Status) protocol.SessionStatus {
	switch status {
	case omp.StatusInterrupted:
		return protocol.SessionStatusInterrupted
	case omp.StatusAborted:
		return protocol.SessionStatusAborted
	case omp.StatusError:
		return protocol.SessionStatusError
	}
	return protocol.SessionStatusIdle
}

// refresh rebuilds the list and publishes what changed.
func (h *Hub) refresh() {
	files, err := h.lister.List()
	if err != nil {
		h.cfg.Log.Error("list sessions", "err", err)
		return
	}
	marks, err := h.cfg.Store.Marks()
	if err != nil {
		h.cfg.Log.Error("read session marks", "err", err)
		return
	}
	added, err := h.cfg.Store.Workspaces()
	if err != nil {
		h.cfg.Log.Error("read workspaces", "err", err)
		return
	}
	pins := h.cfg.Dirs.Pins()
	h.checkLeases(files)

	h.mu.Lock()
	live := make(map[string]*Session, len(h.sessions))
	for id, s := range h.sessions {
		live[id] = s
	}
	held := h.held
	h.mu.Unlock()

	since := h.cfg.Store.Since.UnixMilli()
	next := make(map[string]protocol.SessionSummary, len(files))
	paths := make(map[string]string, len(files))
	for _, file := range files {
		paths[file.ID] = file.Path
	}
	finish := func(sum protocol.SessionSummary, lastMessage time.Time) {
		mark := marks[sum.ID]
		sum.Archived = mark.Archived
		sum.Pinned = pins[sum.ID]
		sum.Unread = (mark.ReadAt == store.Unread || lastMessage.UnixMilli() > max(mark.ReadAt, since)) &&
			sum.Status != protocol.SessionStatusWorking && sum.Status != protocol.SessionStatusStarting
		next[sum.ID] = sum
	}
	for _, row := range omp.Fold(files, pins) {
		sum := protocol.SessionSummary{
			ID: row.ID, Cwd: row.Cwd, Title: row.Title, Preview: row.Preview,
			CreatedAt: row.Created.UnixMilli(), ModifiedAt: row.Active().UnixMilli(),
			Status: summaryStatus(row.Status), Folded: row.Hidden, Unsupported: row.Version > omp.SessionVersion,
		}
		s := live[row.ID]
		if s != nil {
			s.describe(&sum)
		} else if held[row.ID] && sum.Status == protocol.SessionStatusInterrupted {
			// Not cut off: another omp is in the middle of the turn.
			sum.Status = protocol.SessionStatusWorking
		}
		if sum.Status == protocol.SessionStatusWorking && (s == nil || !s.fed()) {
			sum.TurnStartedAt = h.lister.TurnStart(row.Path)
		}
		finish(sum, row.LastMessage)
	}
	// Running sessions omp has not written yet.
	for id, s := range live {
		if _, ok := paths[id]; ok || s.isAgent() {
			continue
		}
		sum := protocol.SessionSummary{ID: id}
		if s.describe(&sum) {
			finish(sum, time.Time{})
		}
	}

	// Directories with the latest activity first.
	latest := map[string]int64{}
	for _, path := range added {
		latest[path] = 0
	}
	for _, sum := range next {
		if sum.Cwd != "" {
			latest[sum.Cwd] = max(latest[sum.Cwd], sum.ModifiedAt)
		}
	}
	workspaces := make([]protocol.Workspace, 0, len(latest))
	for path := range latest {
		workspaces = append(workspaces, protocol.Workspace{Path: path, Added: slices.Contains(added, path)})
	}
	slices.SortFunc(workspaces, func(a, b protocol.Workspace) int {
		return cmp.Or(cmp.Compare(latest[b.Path], latest[a.Path]), strings.Compare(a.Path, b.Path))
	})

	h.mu.Lock()
	defer h.mu.Unlock()
	var change protocol.SessionListChange
	for id, sum := range next {
		if h.list[id] != sum {
			change.Upserts = append(change.Upserts, sum)
		}
	}
	for id := range h.list {
		if _, ok := next[id]; !ok {
			change.Removed = append(change.Removed, id)
		}
	}
	if !reflect.DeepEqual(workspaces, h.workspaces) {
		change.Workspaces = workspaces
	}
	h.list, h.paths, h.workspaces = next, paths, workspaces
	if len(change.Upserts)+len(change.Removed) == 0 && change.Workspaces == nil {
		return
	}
	data, _ := json.Marshal(change)
	for sub := range h.watchers {
		sub.Send("sessions", data)
	}
}

// checkLeases asks omp which unfinished sessions another process is working on.
func (h *Hub) checkLeases(files []*omp.Info) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.watchers) == 0 {
		return
	}
	var ids []string
	for _, file := range files {
		if time.Since(file.Modified) > leaseWindow {
			continue
		}
		s := h.sessions[file.ID]
		if file.Status == omp.StatusInterrupted && (s == nil || !s.ours()) {
			ids = append(ids, file.ID)
		}
	}
	key := strings.Join(ids, " ")
	if key == h.leaseKey && (len(ids) == 0 || time.Since(h.leasedAt) < leaseInterval) {
		return
	}
	h.leaseKey, h.leasedAt = key, time.Now()
	if len(ids) == 0 {
		h.held = map[string]bool{}
		return
	}
	go func() {
		held, err := h.leases(h.ctx, ids...)
		if err != nil {
			h.cfg.Log.Warn("check session leases", "err", err)
			return
		}
		h.mu.Lock()
		h.held = held
		h.mu.Unlock()
		h.touch()
	}()
}

// leases returns which sessions another omp process owns.
func (h *Hub) leases(ctx context.Context, ids ...string) (map[string]bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, h.cfg.Omp, append([]string{"session", "lease", "--json", "--"}, ids...)...)
	cmd.Env = h.cfg.Env
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	var report struct {
		Held []string `json:"held"`
	}
	if err := json.Unmarshal(out, &report); err != nil {
		return nil, err
	}
	held := map[string]bool{}
	for _, id := range report.Held {
		held[id] = true
	}
	return held, nil
}

// session returns the in-memory session of id, creating it when it has a file.
func (h *Hub) session(id string) (*Session, error) {
	h.mu.Lock()
	if s := h.sessions[id]; s != nil {
		s.keep()
		h.mu.Unlock()
		return s, nil
	}
	path := h.paths[id]
	h.mu.Unlock()
	if strings.Contains(id, agentSeparator) {
		return h.agentSession(id)
	}
	if path == "" {
		// Written since the last scan?
		h.refresh()
		h.mu.Lock()
		path = h.paths[id]
		h.mu.Unlock()
	}
	if path == "" {
		return nil, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Session not found"}
	}
	return h.adopt(id, path, ""), nil
}

// adopt returns the session of id, creating it with the given file or directory.
func (h *Hub) adopt(id, path, cwd string) *Session {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.sessions[id]
	if s == nil {
		s = newSession(h, id, path, cwd)
		h.sessions[id] = s
	}
	s.keep()
	return s
}

// forget drops a session whose file was deleted.
func (h *Hub) forget(id string) {
	h.mu.Lock()
	delete(h.sessions, id)
	delete(h.paths, id)
	h.mu.Unlock()
	h.touch()
	h.services.touch()
}

func (h *Hub) Session(id string) (*Session, error) { return h.session(id) }

// Create opens a session in cwd under an id chosen here. It is a draft: omp
// starts when a client shows it, and writes it with the first message.
func (h *Hub) Create(cwd string) (string, error) {
	cwd, err := h.Dir(cwd)
	if err != nil {
		return "", err
	}
	id := newUUID()
	h.adopt(id, "", cwd)
	return id, nil
}

// Dir checks that a path typed by the user is a directory and makes it absolute.
func (h *Hub) Dir(path string) (string, error) {
	path = expandHome(path)
	if !filepath.IsAbs(path) {
		return "", badRequest("Enter an absolute path")
	}
	path = filepath.Clean(path)
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return "", badRequest("Directory not found: " + path)
	}
	// omp names directories so on macOS, where /tmp is /private/tmp.
	if short, ok := strings.CutPrefix(path, "/private/"); ok {
		if other, err := os.Stat("/" + short); err == nil && os.SameFile(info, other) {
			path = "/" + short
		}
	}
	return path, nil
}

func (h *Hub) AddWorkspace(path string) error {
	path, err := h.Dir(path)
	if err != nil {
		return err
	}
	defer h.touch()
	return h.cfg.Store.AddWorkspace(path)
}

func (h *Hub) RemoveWorkspace(path string) error {
	defer h.touch()
	return h.cfg.Store.RemoveWorkspace(path)
}

// Update changes the marks of a session.
func (h *Hub) Update(p protocol.SessionUpdateParams) error {
	defer h.touch()
	if p.Read != nil {
		at := time.Now().UnixMilli()
		if !*p.Read {
			at = store.Unread
		}
		if err := h.cfg.Store.SetRead(p.SessionID, at); err != nil {
			return err
		}
	}
	if p.Archived != nil {
		return h.cfg.Store.SetArchived(p.SessionID, *p.Archived)
	}
	return nil
}

// ListDirs completes a directory path.
func (h *Hub) ListDirs(prefix string) []string {
	path := expandHome(prefix)
	dirs := []string{}
	if !filepath.IsAbs(path) {
		return dirs
	}
	dir, partial := filepath.Split(path)
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(strings.ToLower(name), strings.ToLower(partial)) ||
			strings.HasPrefix(name, ".") && !strings.HasPrefix(partial, ".") {
			continue
		}
		// Stat follows symlinked directories.
		if info, err := os.Stat(filepath.Join(dir, name)); err == nil && info.IsDir() {
			dirs = append(dirs, filepath.Join(dir, name))
			if len(dirs) == 50 {
				break
			}
		}
	}
	return dirs
}

func expandHome(path string) string {
	if path == "~" || strings.HasPrefix(path, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			// Keep a trailing slash: it means "inside this directory".
			return home + path[1:]
		}
	}
	return path
}

func badRequest(message string) error {
	return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: message}
}

// rpcError maps a failed omp command to a protocol error.
func rpcError(err error) error {
	var failure *omprpc.CommandError
	if !errors.As(err, &failure) {
		return err
	}
	if failure.Code == "session_busy" {
		return &protocol.Error{Code: protocol.ErrorCodeSessionBusy, Message: "The session is busy, try again later"}
	}
	return &protocol.Error{Code: protocol.ErrorCodeInternal, Message: failure.Message}
}
