package hub

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/omp"
	"pastai/internal/protocol"
)

// setJobs takes the extension's list of background jobs.
func (p *proc) setJobs(text string) {
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	var jobs []protocol.Job
	if text != "" {
		if err := json.Unmarshal([]byte(text), &jobs); err != nil {
			p.hub.cfg.Log.Warn("read the background jobs", "session", s.id, "text", text)
			return
		}
	}
	p.jobs = jobs
	s.publishJobs()
}

// jobs are the background jobs of the process. Callers hold mu.
func (s *Session) jobs() []protocol.Job {
	if s.proc == nil {
		return nil
	}
	return s.proc.jobs
}

// publishJobs sends the jobs that changed and names those omp forgot. Callers hold mu.
func (s *Session) publishJobs() {
	jobs := s.jobs()
	event := protocol.SessionEvent{Type: protocol.SessionEventTypeJobs}
	same := func(id string) func(protocol.Job) bool { return func(job protocol.Job) bool { return job.ID == id } }
	for _, job := range jobs {
		if at := slices.IndexFunc(s.sentJobs, same(job.ID)); at < 0 || s.sentJobs[at] != job {
			event.Jobs = append(event.Jobs, job)
		}
	}
	for _, job := range s.sentJobs {
		if !slices.ContainsFunc(jobs, same(job.ID)) {
			event.Removed = append(event.Removed, job.ID)
		}
	}
	s.sentJobs = jobs
	if len(event.Jobs)+len(event.Removed) > 0 {
		s.publish(event)
	}
}

// StopJob ends a background job. The list shows when it did.
func (s *Session) StopJob(ctx context.Context, id string) error {
	p, err := s.current()
	if err != nil {
		return err
	}
	s.mu.Lock()
	running := slices.ContainsFunc(p.jobs, func(job protocol.Job) bool {
		return job.ID == id && job.Status == protocol.JobStatusRunning
	})
	s.mu.Unlock()
	if !running {
		return badRequest("The background task is not running")
	}
	_, err = p.client.Prompt(ctx, omprpc.PromptCommand{Message: "/" + omp.StopJobCommand + " " + id})
	return rpcError(err)
}
