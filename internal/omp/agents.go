package omp

import (
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// AgentFile is the session file of a subagent.
type AgentFile struct {
	Path string
	ID   string
	// Agent is the name of its definition, e.g. "task" or "scout".
	Agent string
	Task  string
	Model string
	// ToolCallID is the call of the task tool that started it.
	ToolCallID string
	Started    time.Time
	Ended      time.Time
	Status     Status
}

// ReadAgents reads the subagents of a session; the first started come first.
func ReadAgents(session string) []AgentFile {
	var agents []AgentFile
	eachAgentFile(session, func(path, id string) {
		if agent, ok := readAgent(path, id); ok {
			agents = append(agents, agent)
		}
	})
	slices.SortStableFunc(agents, func(a, b AgentFile) int { return a.Started.Compare(b.Started) })
	return agents
}

// eachAgentFile visits the files of a session's subagents, which omp keeps in a
// directory named after the session file.
func eachAgentFile(session string, visit func(path, id string)) {
	root := strings.TrimSuffix(session, ".jsonl")
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.IsDir() {
			if name := entry.Name(); path != root && (name == "blobs" || name == "local") {
				return filepath.SkipDir
			}
			return nil
		}
		// Advisors keep their files there too.
		if id, ok := strings.CutSuffix(entry.Name(), ".jsonl"); ok && !strings.HasPrefix(id, "__") {
			visit(path, id)
		}
		return nil
	})
}

func readAgent(path, id string) (AgentFile, bool) {
	stat, err := os.Stat(path)
	if err != nil {
		return AgentFile{}, false
	}
	info := scanFile(path, stat)
	if info == nil || info.Version > SessionVersion {
		return AgentFile{}, false
	}
	file, err := os.Open(path)
	if err != nil {
		return AgentFile{}, false
	}
	defer file.Close()
	agent := AgentFile{Path: path, ID: id, Started: info.Created, Ended: info.Active(), Status: info.Status}
	found := false
	eachLine(io.Reader(file), func(line []byte) bool {
		if bytes.Contains(line, []byte(`"type":"session_init"`)) {
			var init struct {
				Type       string `json:"type"`
				Agent      string `json:"agent"`
				Task       string `json:"task"`
				Model      string `json:"resolvedModel"`
				ToolCallID string `json:"parentToolCallId"`
			}
			if json.Unmarshal(line, &init) == nil && init.Type == "session_init" {
				agent.Agent, agent.Task, agent.Model, agent.ToolCallID = init.Agent, TaskSummary(init.Task), init.Model, init.ToolCallID
				found = true
			}
		}
		return !found && !bytes.HasPrefix(line, []byte(`{"type":"message"`))
	})
	// omp marks those that were stopped.
	if _, err := os.Stat(path + ".tombstone"); err == nil {
		agent.Status = StatusAborted
	}
	return agent, found
}

// TaskSummary is the first line of an assignment that says something.
func TaskSummary(task string) string {
	for line := range strings.Lines(task) {
		line = CleanLine(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "Complete") && strings.HasSuffix(line, "thoroughly:") {
			continue
		}
		return clip(line, previewLen)
	}
	return ""
}
