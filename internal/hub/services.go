package hub

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"pastai/internal/protocol"
)

const (
	servicesInterval = 5 * time.Second
	// servicesTimeout is longer than omp waits before it kills a service it stops.
	servicesTimeout = 15 * time.Second
	// serviceKept is how long an ended service stays listed; omp never drops it.
	serviceKept     = time.Hour
	serviceLogBytes = 32 * 1024
	// shellWorker is the argument by which omp starts the shell of a service.
	shellWorker = "__omp_worker_shell_process"
)

// services follows the services of the projects on screen.
type services struct {
	kick chan struct{}
	done chan struct{}

	// mu may be taken while holding Session.mu, never the other way round.
	mu       sync.Mutex
	projects map[string]*project
	// due are the directories to read before the next poll.
	due map[string]bool
}

// project is a directory whose services were asked for.
type project struct {
	// reading serializes reads, so that an older list never replaces a newer one.
	reading sync.Mutex
	// failure of the last read, guarded by reading.
	failure string
	// list is guarded by services.mu, and replaced rather than changed.
	list []protocol.Service
}

func newServices() *services {
	return &services{
		kick: make(chan struct{}, 1), done: make(chan struct{}),
		projects: map[string]*project{}, due: map[string]bool{},
	}
}

func (v *services) project(dir string) *project {
	v.mu.Lock()
	defer v.mu.Unlock()
	p := v.projects[dir]
	if p == nil {
		p = &project{}
		v.projects[dir] = p
	}
	return p
}

// list is what is known about dir.
func (v *services) list(dir string) []protocol.Service {
	v.mu.Lock()
	defer v.mu.Unlock()
	if p := v.projects[dir]; p != nil {
		return p.list
	}
	return nil
}

// touch has dir read soon.
func (v *services) touch(dir string) {
	if dir == "" {
		return
	}
	v.mu.Lock()
	v.due[dir] = true
	v.mu.Unlock()
	select {
	case v.kick <- struct{}{}:
	default:
	}
}

func (v *services) takeDue() map[string]bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	due := v.due
	v.due = map[string]bool{}
	return due
}

func (h *Hub) pollServices() {
	defer close(h.services.done)
	ticker := time.NewTicker(servicesInterval)
	defer ticker.Stop()
	for {
		var dirs map[string]bool
		select {
		case <-h.ctx.Done():
			return
		case <-ticker.C:
			dirs = map[string]bool{}
			for _, s := range h.watched() {
				if dir := s.project(); dir != "" {
					dirs[dir] = true
				}
			}
		case <-h.services.kick:
			dirs = h.services.takeDue()
		}
		var reads sync.WaitGroup
		for dir := range dirs {
			// A failure is logged, and the next poll tries again.
			reads.Go(func() { _, _ = h.readServices(h.ctx, dir) })
		}
		reads.Wait()
	}
}

// watched are the sessions clients have open.
func (h *Hub) watched() []*Session {
	h.mu.Lock()
	sessions := slices.Collect(maps.Values(h.sessions))
	h.mu.Unlock()
	return slices.DeleteFunc(sessions, func(s *Session) bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return len(s.subs) == 0
	})
}

// readServices asks omp for the services of dir and shows them on its open
// sessions. After a failure the last list stays.
func (h *Hub) readServices(ctx context.Context, dir string) ([]protocol.Service, error) {
	p := h.services.project(dir)
	p.reading.Lock()
	defer p.reading.Unlock()
	out, err := h.ps(ctx, dir, "--json")
	var list []protocol.Service
	if err == nil {
		list, err = parseServices(out, time.Now())
	}
	if err != nil {
		if text := err.Error(); text != p.failure && h.ctx.Err() == nil {
			p.failure = text
			h.cfg.Log.Warn("read services", "dir", dir, "err", err)
		}
		return nil, err
	}
	p.failure = ""
	h.services.mu.Lock()
	p.list = list
	h.services.mu.Unlock()
	for _, s := range h.watched() {
		s.mu.Lock()
		s.publishServices()
		s.mu.Unlock()
	}
	return list, nil
}

// ps runs omp ps for the project in dir. Listing never starts omp's daemon;
// the other actions do when it is not running, and it ends by itself again.
func (h *Hub) ps(ctx context.Context, dir string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, servicesTimeout)
	defer cancel()
	// A request does not end with its client, but it does with the hub.
	defer context.AfterFunc(h.ctx, cancel)()
	cmd := exec.CommandContext(ctx, h.cfg.Omp, append([]string{"ps", "--dir", dir}, args...)...)
	cmd.Env = h.cfg.Env
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "omp did not answer in time"}
	}
	if failure := new(exec.ExitError); errors.As(err, &failure) {
		if text := strings.TrimSpace(stripANSI(string(failure.Stderr))); text != "" {
			return nil, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: text}
		}
	}
	return out, err
}

var ansiEscape = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]`)

func stripANSI(text string) string { return ansiEscape.ReplaceAllString(text, "") }

// parseServices reads the output of omp ps --json: the services of the project
// that run or ended lately, live ones first, then the newest first.
func parseServices(data []byte, now time.Time) ([]protocol.Service, error) {
	var report struct {
		Reports []struct {
			Scope struct {
				Kind string `json:"kind"`
			} `json:"scope"`
			Units []struct {
				ID           string                 `json:"id"`
				Kind         string                 `json:"kind"`
				Key          string                 `json:"key"`
				State        protocol.ServiceStatus `json:"state"`
				Owner        string                 `json:"owner"`
				Command      string                 `json:"command"`
				StartedAt    int64                  `json:"startedAt"`
				ExitedAt     int64                  `json:"exitedAt"`
				ExitCode     int                    `json:"exitCode"`
				ExitReason   string                 `json:"exitReason"`
				RestartCount int                    `json:"restartCount"`
			} `json:"units"`
		} `json:"reports"`
	}
	if err := json.Unmarshal(data, &report); err != nil {
		return nil, err
	}
	var list []protocol.Service
	for _, r := range report.Reports {
		if r.Scope.Kind != "project" {
			continue
		}
		for _, u := range r.Units {
			// omp's shared browsers are processes of the project too.
			if u.Kind != "proc" || u.Key == "omp.browser.headless" || u.Key == "omp.browser.headed" {
				continue
			}
			service := protocol.Service{
				ID: u.ID, Name: u.Key, Status: u.State, Command: serviceCommand(u.Command), Owner: u.Owner,
				StartedAt: u.StartedAt, EndedAt: u.ExitedAt, ExitCode: u.ExitCode, Restarts: u.RestartCount,
			}
			if u.ExitReason == "stopped" {
				// Of the signal: it did not fail.
				service.ExitCode = 0
			}
			// A service that went down with omp's daemon has no time of its end.
			if serviceEnded(service) && now.Sub(time.UnixMilli(cmp.Or(u.ExitedAt, u.StartedAt))) > serviceKept {
				continue
			}
			list = append(list, service)
		}
	}
	slices.SortFunc(list, func(x, y protocol.Service) int {
		if ended := serviceEnded(x); ended != serviceEnded(y) {
			if ended {
				return 1
			}
			return -1
		}
		return cmp.Or(cmp.Compare(y.StartedAt, x.StartedAt), strings.Compare(x.ID, y.ID))
	})
	return list, nil
}

func serviceEnded(service protocol.Service) bool {
	return service.Status == protocol.ServiceStatusExited || service.Status == protocol.ServiceStatusFailed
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

// project is the directory whose services the session shows; empty for the
// conversation of a subagent.
func (s *Session) project() string {
	if s.isAgent() {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.tr.Meta.Cwd
}

// publishServices sends the known services of the project when they changed.
// Callers hold mu.
func (s *Session) publishServices() {
	if s.isAgent() {
		return
	}
	list := s.hub.services.list(s.tr.Meta.Cwd)
	if slices.Equal(list, s.sentServices) {
		return
	}
	s.sentServices = list
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeServices, Services: list})
}

// service finds a service of the project. It asks omp, because what may be done
// depends on whether the service still runs.
func (s *Session) service(ctx context.Context, id string) (dir string, found protocol.Service, err error) {
	missing := &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Service not found"}
	dir = s.project()
	if dir == "" {
		return "", found, missing
	}
	list, err := s.hub.readServices(ctx, dir)
	if err != nil {
		return "", found, err
	}
	at := slices.IndexFunc(list, func(service protocol.Service) bool { return service.ID == id })
	if at < 0 {
		return "", found, missing
	}
	return dir, list[at], nil
}

// ServiceLogs returns the end of a service's output.
func (s *Session) ServiceLogs(ctx context.Context, id string) (protocol.ServiceLogsResult, error) {
	dir, service, err := s.service(ctx, id)
	if err != nil {
		return protocol.ServiceLogsResult{}, err
	}
	out, err := s.hub.ps(ctx, dir, "logs", id, "--lines", "200")
	if err != nil {
		return protocol.ServiceLogsResult{}, err
	}
	return protocol.ServiceLogsResult{Text: serviceLog(string(out), service.Name)}, nil
}

// serviceLog cuts the output of omp ps logs to the end of what the service
// wrote: omp adds a line with the state of the service.
func serviceLog(text, name string) string {
	text = strings.TrimSuffix(text, "\n")
	start := strings.LastIndexByte(text, '\n') + 1
	if last := stripANSI(text[start:]); strings.HasPrefix(last, "["+name+": ") && strings.HasSuffix(last, "]") {
		text = text[:start]
	}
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
	dir, service, err := s.service(ctx, id)
	if err != nil {
		return err
	}
	if serviceEnded(service) {
		return badRequest("The service is not running")
	}
	defer s.hub.services.touch(dir)
	_, err = s.hub.ps(ctx, dir, "stop", id)
	return err
}
