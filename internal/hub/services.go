package hub

import (
	"cmp"
	"context"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"pastai/internal/omp"
	"pastai/internal/protocol"
)

const (
	// serviceKept is how long an ended service stays listed; omp keeps it longer.
	serviceKept     = time.Hour
	serviceLogBytes = 32 * 1024
	serviceLogLines = 200
	// serviceFollow is how long a request for new output waits. No request timeout
	// of the daemon or the web app may be shorter.
	serviceFollow = 25 * time.Second
	// shellWorker is the argument by which omp starts the shell of a service.
	shellWorker = "__omp_worker_shell_process"
)

// serviceTimes are the delays of the connection to omp's daemon.
type serviceTimes struct {
	// leave is how long the connection outlives the last watcher, for a page that reloads.
	leave time.Duration
	// grace is how long the last list stays without a connection: a daemon that
	// becomes a newer build is back sooner.
	grace time.Duration
	// Lost connections are dialed again after retryMin, then up to every retryMax.
	retryMin, retryMax time.Duration
	// refused is the delay after a daemon that cannot be used.
	refused time.Duration
	// expire is how often ended services are checked for their age.
	expire time.Duration
}

var defaultServiceTimes = serviceTimes{
	leave: 5 * time.Second, grace: 10 * time.Second, retryMin: 50 * time.Millisecond, retryMax: 2 * time.Second,
	refused: 30 * time.Second, expire: time.Minute,
}

// services knows the services of all projects, over one connection to omp's
// daemon. It is held only while somebody watches, because omp's daemon does not
// exit while it is open.
type services struct {
	times serviceTimes
	// kick has the connection opened or closed, after what watched reports changed.
	kick chan struct{}
	done chan struct{}

	// mu may be taken while holding Session.mu, never the other way round.
	mu sync.Mutex
	// calls are the requests that need the connection.
	calls int
	// units are the services as last known, also while there is no connection.
	units map[string]omp.Unit
	// link is nil while there is no connection. Then down tells that none is about
	// to come, and failure why, unless omp's daemon just does not run.
	link    *omp.Daemon
	down    bool
	failure string
	// changed is closed and replaced when link or down changed.
	changed   chan struct{}
	followers map[*follower]bool
}

// follower is a request that waits for output of one run of a service.
type follower struct {
	unit, generation string
	// restarted ends it: the output of the next run starts from zero.
	restarted context.CancelFunc
}

func newServices(times serviceTimes) *services {
	return &services{
		times: times, kick: make(chan struct{}, 1), done: make(chan struct{}),
		units: map[string]omp.Unit{}, changed: make(chan struct{}), followers: map[*follower]bool{},
	}
}

// touch has the need for the connection checked.
func (v *services) touch() {
	select {
	case v.kick <- struct{}{}:
	default:
	}
}

// setLink notes the connection, or without one whether to wait for it.
func (v *services) setLink(link *omp.Daemon, down bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.link, v.down = link, down
	v.notify()
}

// notify wakes those who wait for a connection. Callers hold mu.
func (v *services) notify() {
	close(v.changed)
	v.changed = make(chan struct{})
}

// lost gives up on the connection for now, and with it on the last list.
func (v *services) lost(failure string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	clear(v.units)
	v.link, v.down, v.failure = nil, true, failure
	v.notify()
}

// setUnits takes the list of a new connection.
func (v *services) setUnits(units []omp.Unit) {
	v.mu.Lock()
	defer v.mu.Unlock()
	clear(v.units)
	for _, unit := range units {
		if isService(unit) {
			v.units[unit.ID] = unit
		}
	}
	// The connection follows at once.
	v.down, v.failure = false, ""
}

// setUnit takes a change; it reports whether a list may show it.
func (v *services) setUnit(unit omp.Unit, removed bool) bool {
	if !isService(unit) {
		return false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	before, known := v.units[unit.ID]
	if removed {
		delete(v.units, unit.ID)
		return known
	}
	v.units[unit.ID] = unit
	for f := range v.followers {
		if f.unit == unit.ID && f.generation != unit.Generation {
			f.restarted()
		}
	}
	return before != unit
}

// setEnded takes the end of a run from the answer to a stop, unless a newer run is
// known already; it reports whether a list may show it.
func (v *services) setEnded(unit omp.Unit) bool {
	if !serviceEnded(protocol.ServiceStatus(unit.State)) {
		return false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	before, known := v.units[unit.ID]
	if !known || before.Generation != unit.Generation || before == unit {
		return false
	}
	v.units[unit.ID] = unit
	return true
}

// list returns the services of a directory that run or ended lately, live ones
// first, then the newest first, and why there are none when they cannot be read.
// Those whose owner is not own are marked, and left out once they ended.
func (v *services) list(dir string, now time.Time, own func(owner string) bool) ([]protocol.Service, string) {
	v.mu.Lock()
	units := slices.Collect(maps.Values(v.units))
	failure := v.failure
	v.mu.Unlock()
	if len(units) == 0 {
		return nil, failure
	}
	dir = canonical(dir)
	var list []protocol.Service
	for _, unit := range units {
		if !shown(unit, now) || !sameDir(dir, unit.Scope.Dir) {
			continue
		}
		item := service(unit)
		// Without an owner nobody else might show it.
		item.Other = unit.Owner != "" && !own(unit.Owner)
		if !item.Other || !serviceEnded(item.Status) {
			list = append(list, item)
		}
	}
	slices.SortFunc(list, func(x, y protocol.Service) int {
		if ended := serviceEnded(x.Status); ended != serviceEnded(y.Status) {
			if ended {
				return 1
			}
			return -1
		}
		return cmp.Or(cmp.Compare(y.StartedAt, x.StartedAt), strings.Compare(x.ID, y.ID))
	})
	return list, failure
}

// isService tells the services of projects from what else omp's daemon runs.
// omp's shared browsers are processes of a project too.
func isService(unit omp.Unit) bool {
	return unit.Kind == "proc" && unit.Scope.Kind == "project" &&
		unit.Key != "omp.browser.headless" && unit.Key != "omp.browser.headed"
}

func shown(unit omp.Unit, now time.Time) bool {
	// A service that went down with omp's daemon has no time of its end.
	return !serviceEnded(protocol.ServiceStatus(unit.State)) ||
		now.Sub(time.UnixMilli(cmp.Or(unit.ExitedAt, unit.StartedAt))) <= serviceKept
}

func service(unit omp.Unit) protocol.Service {
	result := protocol.Service{
		ID: unit.ID, Name: unit.Key, Status: protocol.ServiceStatus(unit.State), Command: serviceCommand(unit.Command), Owner: unit.Owner,
		StartedAt: unit.StartedAt, EndedAt: unit.ExitedAt, ExitCode: unit.ExitCode, Restarts: unit.RestartCount,
	}
	if unit.ExitReason == "stopped" {
		// Of the signal: it did not fail.
		result.ExitCode = 0
	}
	return result
}

func serviceEnded(status protocol.ServiceStatus) bool {
	return status == protocol.ServiceStatusExited || status == protocol.ServiceStatusFailed
}

// serviceCommand is what the agent wrote of a command line that omp wrapped.
func serviceCommand(line string) string {
	if _, args, ok := strings.Cut(line, shellWorker); ok {
		if _, command, ok := strings.Cut(args, " -- "); ok {
			return command
		}
	}
	return line
}

// canonical is the path omp knows a directory by.
func canonical(dir string) string {
	if path, err := filepath.EvalSymlinks(dir); err == nil {
		return path
	}
	return filepath.Clean(dir)
}

// sameDir compares canonical paths. On macOS omp's have the letter case of the
// disk, which EvalSymlinks does not look up.
func sameDir(x, y string) bool {
	if x == y {
		return true
	}
	if !strings.EqualFold(x, y) {
		return false
	}
	one, err := os.Stat(x)
	if err != nil {
		return false
	}
	other, err := os.Stat(y)
	return err == nil && os.SameFile(one, other)
}

// watched are the sessions with services that clients have open.
func (h *Hub) watched() []*Session {
	h.mu.Lock()
	sessions := slices.Collect(maps.Values(h.sessions))
	h.mu.Unlock()
	return slices.DeleteFunc(sessions, func(s *Session) bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return len(s.subs) == 0 || s.isAgent()
	})
}

// showServices publishes what changed to the sessions on screen.
func (h *Hub) showServices() {
	for _, s := range h.watched() {
		s.mu.Lock()
		s.publishServices()
		s.mu.Unlock()
	}
}

// linkServices opens a connection that keeps the services up to date.
func (h *Hub) linkServices(ctx context.Context) (*omp.Daemon, error) {
	getenv := omp.Getenv(h.cfg.Env)
	home := getenv("HOME")
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	// A variable may name a directory that omp creates later.
	addr, err := omp.ResolveDaemon(getenv, home)
	if err != nil {
		return nil, &omp.DaemonError{Message: err.Error()}
	}
	link, err := omp.DialDaemon(ctx, addr)
	if err != nil {
		return nil, err
	}
	err = link.Watch(ctx, func(units []omp.Unit) {
		h.services.setUnits(units)
		h.showServices()
	}, func(unit omp.Unit, removed bool) {
		if h.services.setUnit(unit, removed) {
			h.showServices()
		}
	})
	if err != nil {
		link.Close()
		return nil, err
	}
	return link, nil
}

// refusal is what users read about a daemon that will not work until something
// is changed; empty for one that does not run or answer.
func refusal(err error) string {
	const cannot = "Can't read services: "
	refused := new(omp.DaemonError)
	switch {
	case errors.Is(err, omp.ErrDaemonVersion):
		return cannot + "this version of omp is not supported"
	case errors.As(err, &refused):
		return cannot + refused.Message
	case errors.Is(err, fs.ErrPermission):
		return cannot + err.Error()
	}
	return ""
}

// followServices keeps the connection to omp's daemon while it is needed.
func (h *Hub) followServices() {
	v := h.services
	defer close(v.done)
	type outcome struct {
		link *omp.Daemon
		err  error
	}
	var (
		// active: somebody watches, or left just now.
		active bool
		link   *omp.Daemon
		since  time.Time
		// failures counts attempts since a connection that lasted.
		failures int
		logged   string

		// Nil unless something is due.
		leave, grace, retry <-chan time.Time
		dialed              chan outcome
		dialing             sync.WaitGroup
		giveUp              context.CancelFunc = func() {}
	)
	dial := func() {
		ctx, cancel := context.WithCancel(h.ctx)
		giveUp = cancel
		result := make(chan outcome)
		dialed, retry = result, nil
		dialing.Go(func() {
			link, err := h.linkServices(ctx)
			select {
			case result <- outcome{link, err}:
			case <-ctx.Done():
				if link != nil {
					link.Close()
				}
			}
		})
	}
	again := func() {
		retry = time.After(min(v.times.retryMax, v.times.retryMin<<min(failures, 16)))
		failures++
	}
	disconnect := func() {
		giveUp()
		dialing.Wait()
		if link != nil {
			link.Close()
		}
		link, dialed, leave, grace, retry = nil, nil, nil, nil, nil
	}
	defer disconnect()
	expire := time.NewTicker(v.times.expire)
	defer expire.Stop()
	for {
		var ended <-chan struct{}
		if link != nil {
			ended = link.Ended()
		}
		select {
		case <-h.ctx.Done():
			return
		case <-v.kick:
			v.mu.Lock()
			needed := v.calls > 0
			v.mu.Unlock()
			needed = needed || len(h.watched()) > 0
			switch {
			case needed && !active:
				active, failures = true, 0
				dial()
			case needed:
				leave = nil
			case active && leave == nil:
				leave = time.After(v.times.leave)
			}
		case <-leave:
			// The next watcher sees the last list until the connection is back.
			active = false
			disconnect()
			v.setLink(nil, false)
			// One that came at this very moment.
			v.touch()
		case <-retry:
			dial()
		case result := <-dialed:
			dialed = nil
			giveUp()
			if result.err == nil {
				link, since, grace, logged = result.link, time.Now(), nil, ""
				v.setLink(link, false)
				break
			}
			message := refusal(result.err)
			// A daemon that restarts may drop a few attempts.
			expected := errors.Is(result.err, omp.ErrNoDaemon) || message == "" && grace != nil
			if text := result.err.Error(); text != logged && !expected {
				logged = text
				h.cfg.Log.Warn("connect to omp's daemon", "err", result.err)
			}
			if message != "" {
				grace, retry = nil, time.After(v.times.refused)
			} else {
				again()
			}
			if grace == nil {
				v.lost(message)
				h.showServices()
			}
		case <-ended:
			link.Close()
			link = nil
			if time.Since(since) > v.times.retryMax {
				failures = 0
			}
			v.setLink(nil, false)
			grace = time.After(v.times.grace)
			again()
		case <-grace:
			grace = nil
			v.lost("")
			h.showServices()
		case <-expire.C:
			h.showServices()
		}
	}
}

// daemon returns the connection to omp's daemon, waiting for one that is about
// to come. It stays open until release is called.
func (h *Hub) daemon(ctx context.Context) (link *omp.Daemon, release func(), err error) {
	v := h.services
	v.mu.Lock()
	v.calls++
	v.mu.Unlock()
	v.touch()
	release = func() {
		v.mu.Lock()
		v.calls--
		v.mu.Unlock()
		v.touch()
	}
	for {
		v.mu.Lock()
		link, down, failure, changed := v.link, v.down, v.failure, v.changed
		v.mu.Unlock()
		if link != nil {
			return link, release, nil
		}
		if down {
			release()
			message := cmp.Or(failure, "omp's background services are not running")
			return nil, nil, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: message}
		}
		select {
		case <-changed:
		case <-ctx.Done():
			release()
			return nil, nil, ctx.Err()
		case <-h.ctx.Done():
			release()
			return nil, nil, serviceError(omp.ErrDaemonGone)
		}
	}
}

// serviceError maps a failed call to omp's daemon to a protocol error.
func serviceError(err error) error {
	refused := new(omp.DaemonError)
	message := "The connection to omp's background services was lost"
	switch {
	case err == nil:
		return nil
	case errors.Is(err, omp.ErrDaemonTimeout):
		message = "omp did not answer in time"
	case errors.As(err, &refused):
		message = refused.Message
	}
	return &protocol.Error{Code: protocol.ErrorCodeInternal, Message: message}
}

// publishServices sends the known services of the project when they changed.
// Callers hold mu.
func (s *Session) publishServices() {
	if s.isAgent() {
		return
	}
	s.servicesDir = s.tr.Meta.Cwd
	list, failure := s.hub.services.list(s.servicesDir, time.Now(), func(owner string) bool {
		return owner == s.id || s.lineage.Has(s.path, owner)
	})
	if slices.Equal(list, s.sentServices) && failure == s.sentServicesError {
		return
	}
	s.sentServices, s.sentServicesError = list, failure
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeServices, Services: list, ServicesError: failure})
}

// service finds a service of the project, and the connection to use for it until
// release is called.
func (s *Session) service(ctx context.Context, id string) (link *omp.Daemon, unit omp.Unit, release func(), err error) {
	missing := &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Service not found"}
	if s.isAgent() {
		return nil, unit, nil, missing
	}
	link, release, err = s.hub.daemon(ctx)
	if err != nil {
		return nil, unit, nil, err
	}
	v := s.hub.services
	v.mu.Lock()
	unit, known := v.units[id]
	v.mu.Unlock()
	if !known || !shown(unit, time.Now()) || !sameDir(canonical(s.cwd()), unit.Scope.Dir) {
		release()
		return nil, unit, nil, missing
	}
	return link, unit, release, nil
}

// ServiceLogs returns the end of a service's output, with a cursor as soon as
// there is more than when it was given.
func (s *Session) ServiceLogs(ctx context.Context, id string, cursor *int64) (protocol.ServiceLogsResult, error) {
	none := protocol.ServiceLogsResult{}
	link, unit, release, err := s.service(ctx, id)
	if err != nil {
		return none, err
	}
	defer release()
	var logs omp.UnitLogs
	restarted := false
	if cursor != nil {
		logs, restarted, err = s.hub.services.follow(ctx, link, unit, cursor)
	}
	if cursor == nil || restarted {
		logs, err = link.Logs(ctx, id, serviceLogLines, nil, 0)
	}
	if err != nil {
		return none, serviceError(err)
	}
	return protocol.ServiceLogsResult{Text: serviceLog(cmp.Or(logs.Styled, logs.Text)), Cursor: logs.Cursor}, nil
}

// follow waits for new output. It stops when the service is started again, whose
// output may take long to get beyond the cursor.
func (v *services) follow(ctx context.Context, link *omp.Daemon, unit omp.Unit, cursor *int64) (logs omp.UnitLogs, restarted bool, err error) {
	run, cancel := context.WithCancel(ctx)
	defer cancel()
	f := &follower{unit: unit.ID, generation: unit.Generation, restarted: cancel}
	v.mu.Lock()
	v.followers[f] = true
	if now, ok := v.units[unit.ID]; ok && now.Generation != unit.Generation {
		cancel()
	}
	v.mu.Unlock()
	defer func() {
		v.mu.Lock()
		delete(v.followers, f)
		v.mu.Unlock()
	}()
	logs, err = link.Logs(run, unit.ID, serviceLogLines, cursor, serviceFollow)
	return logs, run.Err() != nil && ctx.Err() == nil, err
}

// serviceLog cuts output to the end that is shown.
func serviceLog(text string) string {
	if cut := len(text) - serviceLogBytes; cut > 0 {
		for cut < len(text) && !utf8.RuneStart(text[cut]) {
			cut++
		}
		text = text[cut:]
	}
	return text
}

// StopService ends a service for all sessions of the project.
func (s *Session) StopService(ctx context.Context, id string) error {
	link, unit, release, err := s.service(ctx, id)
	if err != nil {
		return err
	}
	defer release()
	if serviceEnded(protocol.ServiceStatus(unit.State)) {
		return badRequest("The service is not running")
	}
	now, err := link.Stop(ctx, id, unit.Generation)
	if err != nil {
		return serviceError(err)
	}
	if now.Generation != unit.Generation && !serviceEnded(protocol.ServiceStatus(now.State)) {
		return badRequest("The service was restarted meanwhile and was left running")
	}
	// omp's daemon may answer before it reports the end.
	if s.hub.services.setEnded(now) {
		s.hub.showServices()
	}
	return nil
}
