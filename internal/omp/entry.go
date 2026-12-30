package omp

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"pastai/internal/protocol"
)

const (
	// maxText bounds the text of one block sent with a page; session.item sends the rest.
	maxText = 16 * 1024
	// maxArg bounds one string inside tool arguments.
	maxArg = 4 * 1024
)

type rawEntry struct {
	Type         string          `json:"type"`
	ID           string          `json:"id"`
	ParentID     *string         `json:"parentId"`
	Timestamp    string          `json:"timestamp"`
	ActiveLeafID json.RawMessage `json:"activeLeafId"`
	Message      *rawMessage     `json:"message"`

	// custom_message
	CustomType  string          `json:"customType"`
	Content     json.RawMessage `json:"content"`
	Display     bool            `json:"display"`
	Attribution string          `json:"attribution"`
	Details     json.RawMessage `json:"details"`

	// compaction, branch_summary
	Summary      string `json:"summary"`
	TokensBefore int64  `json:"tokensBefore"`
	TokensAfter  int64  `json:"tokensAfter"`

	// custom_message: omp keeps it from the model
	ExcludeFromContext bool `json:"excludeFromContext"`

	// model_usage: a call outside the conversation, e.g. for a title
	Usage      *rawUsage `json:"usage"`
	Purpose    string    `json:"purpose"`
	StopReason string    `json:"stopReason"`
	Completion struct {
		Reply string `json:"reply"`
		// Offered is only recorded by omp's own composer.
		Offered *bool `json:"offered"`
	} `json:"completion"`

	// title_change, model_change, thinking_level_change
	Title         string `json:"title"`
	Model         string `json:"model"`
	ThinkingLevel string `json:"thinkingLevel"`
	Configured    string `json:"configured"`
}

type rawUsage struct {
	Input         int64 `json:"input"`
	Output        int64 `json:"output"`
	CacheRead     int64 `json:"cacheRead"`
	CacheWrite    int64 `json:"cacheWrite"`
	ContextTokens int64 `json:"contextTokens"`
	Cost          struct {
		Total float64 `json:"total"`
	} `json:"cost"`
}

type rawMessage struct {
	Role               string          `json:"role"`
	Content            json.RawMessage `json:"content"`
	Timestamp          float64         `json:"timestamp"`
	Synthetic          bool            `json:"synthetic"`
	UserInitiated      bool            `json:"userInitiated"`
	Display            bool            `json:"display"`
	ExcludeFromContext bool            `json:"excludeFromContext"`
	CustomType         string          `json:"customType"`

	Provider     string    `json:"provider"`
	Model        string    `json:"model"`
	StopReason   string    `json:"stopReason"`
	ErrorMessage string    `json:"errorMessage"`
	Usage        *rawUsage `json:"usage"`
	// Times in milliseconds: when the reply ended, and how long it and its first token took.
	CompletedAt float64 `json:"completedAt"`
	Duration    float64 `json:"duration"`
	TTFT        float64 `json:"ttft"`

	ToolCallID string          `json:"toolCallId"`
	ToolName   string          `json:"toolName"`
	IsError    bool            `json:"isError"`
	Details    json.RawMessage `json:"details"`

	Command  string `json:"command"`
	Code     string `json:"code"`
	Output   string `json:"output"`
	ExitCode *int   `json:"exitCode"`
	// Cancelled: the user stopped the command, or it ran out of time.
	Cancelled bool `json:"cancelled"`

	Files []struct {
		Path string `json:"path"`
	} `json:"files"`
}

type rawBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	Thinking  string          `json:"thinking"`
	Narration bool            `json:"narration"`
	Data      string          `json:"data"`
	MimeType  string          `json:"mimeType"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Intent    string          `json:"intent"`
	Arguments json.RawMessage `json:"arguments"`
}

func contentBlocks(content json.RawMessage) []rawBlock {
	if len(content) == 0 {
		return nil
	}
	if content[0] == '"' {
		var text string
		_ = json.Unmarshal(content, &text)
		return []rawBlock{{Type: "text", Text: text}}
	}
	var blocks []rawBlock
	_ = json.Unmarshal(content, &blocks)
	return blocks
}

func (m *rawMessage) blocks() []rawBlock { return contentBlocks(m.Content) }

// entry is one parsed transcript entry. item is nil for entries the UI does not show.
type entry struct {
	id     string
	parent string
	// leaf is the active leaf after this entry, usually the entry itself.
	leaf string
	item *protocol.Item
	// above is the closest shown entry before this one.
	above string
	// usage counts for the session even off the active branch.
	usage *rawUsage
	// own marks usage of the agent's own request, the one its cache rate is about.
	own bool
	// recordedAt is when omp wrote the entry.
	recordedAt int64
	// reply is set on messages of the agent.
	reply reply
	// turn is nil outside the agent's turns.
	turn *turn
	// newContext: the prompt starts over here, and its cache with it.
	newContext bool

	// status is set on messages.
	status Status
	// The rest updates the session's metadata when the entry is on the branch.
	title    string
	model    *protocol.ModelRef
	thinking string
	context  int64
	todo     []protocol.TodoPhase
	images   map[string][]byte
	// shell is set on results of the bash tool.
	shell ShellRun
	// said: the conversation went on, so a prediction made before is void.
	said bool
	// predicted marks an attempt to predict the message after the parent;
	// predictions is empty when it gave nothing.
	predicted   bool
	predictions []string
}

// parseEntry converts one JSONL line or get_entries element. A line that does
// not parse gives an entry without an id.
func parseEntry(line []byte) entry {
	var raw rawEntry
	if json.Unmarshal(line, &raw) != nil || raw.ID == "" || raw.Type == "session" || raw.Type == "title" {
		return entry{}
	}
	e := entry{id: raw.ID, leaf: raw.ID}
	if raw.ParentID != nil {
		e.parent = *raw.ParentID
	}
	if len(raw.ActiveLeafID) > 0 {
		e.leaf = ""
		_ = json.Unmarshal(raw.ActiveLeafID, &e.leaf)
	}
	item := &protocol.Item{ID: raw.ID}
	switch raw.Type {
	case "message":
		m := raw.Message
		e.said = m != nil && !m.ExcludeFromContext && !aside(m.CustomType)
	case "custom_message":
		e.said = !raw.ExcludeFromContext && !aside(raw.CustomType)
	case "compaction", "branch_summary", "reset_boundary":
		e.said = true
	}
	if at, err := time.Parse(time.RFC3339, raw.Timestamp); err == nil {
		e.recordedAt = at.UnixMilli()
		item.Time = e.recordedAt
	}
	switch raw.Type {
	case "message":
		if raw.Message != nil {
			e.message(raw.Message, item)
		}
	case "custom_message":
		if text, ok := skillPrompt(&raw); ok {
			item.Kind = protocol.ItemKindUser
			item.Blocks = []protocol.Block{textBlock(protocol.BlockTypeText, text)}
			e.item = item
		} else if raw.Display {
			item.Kind, item.Label = protocol.ItemKindCustom, raw.CustomType
			item.Blocks = e.convert(contentBlocks(raw.Content))
			e.item = item
		}
	case "compaction", "branch_summary":
		item.Kind = protocol.ItemKindCompaction
		if raw.Type == "branch_summary" {
			item.Kind = protocol.ItemKindBranchSummary
		}
		item.Blocks = []protocol.Block{textBlock(protocol.BlockTypeText, raw.Summary)}
		item.TokensBefore, item.TokensAfter = raw.TokensBefore, raw.TokensAfter
		e.context = raw.TokensAfter
		e.newContext = raw.Type == "compaction"
		e.item = item
	case "model_usage":
		e.usage = raw.Usage
		if raw.Purpose == predictionPurpose {
			e.predicted = true
			if raw.StopReason == "stop" && (raw.Completion.Offered == nil || *raw.Completion.Offered) {
				e.predictions = parsePredictions(raw.Completion.Reply)
			}
		}
	case "reset_boundary":
		e.newContext = true
		item.Kind = protocol.ItemKindClear
		e.item = item
	case "title_change":
		e.title = raw.Title
	case "model_change":
		if provider, id, ok := strings.Cut(raw.Model, "/"); ok {
			e.model = &protocol.ModelRef{Provider: provider, ID: id, Name: id}
		}
	case "thinking_level_change":
		e.thinking = raw.Configured
		if e.thinking == "" {
			e.thinking = raw.ThinkingLevel
		}
	}
	return e
}

// aside reports whether omp adds messages of this type after a turn without
// changing what the user would reply to.
func aside(customType string) bool {
	return customType == "advisor" || customType == "eval-state-context"
}

func (e *entry) message(m *rawMessage, item *protocol.Item) {
	if m.Timestamp > 0 {
		item.Time = int64(m.Timestamp)
	}
	switch m.Role {
	case "user":
		e.status = messageStatus(m)
		if m.Synthetic {
			return
		}
		item.Kind = protocol.ItemKindUser
		item.Blocks = e.convert(m.blocks())
	case "developer":
		if !m.UserInitiated {
			return
		}
		e.status = messageStatus(m)
		item.Kind = protocol.ItemKindContinue
	case "assistant":
		e.status = messageStatus(m)
		item.Kind = protocol.ItemKindAssistant
		item.Blocks = e.convert(m.blocks())
		item.Model, item.StopReason, item.Error = m.Model, m.StopReason, m.ErrorMessage
		e.reply = reply{endedAt: int64(m.CompletedAt), durationMs: m.Duration, ttftMs: m.TTFT}
		if e.reply.endedAt == 0 {
			e.reply.endedAt = item.Time + int64(m.Duration)
		}
		if m.Provider != "" && m.Model != "" {
			e.model = &protocol.ModelRef{Provider: m.Provider, ID: m.Model, Name: m.Model}
		}
		if u := m.Usage; u != nil {
			e.usage, e.own = u, true
			e.context = u.ContextTokens
			if e.context == 0 {
				e.context = u.Input + u.Output + u.CacheRead + u.CacheWrite
			}
		}
	case "toolResult":
		e.status = messageStatus(m)
		item.Kind = protocol.ItemKindToolResult
		item.Blocks = e.convert(m.blocks())
		item.ToolCallID, item.ToolName, item.IsError = m.ToolCallID, m.ToolName, m.IsError
		var details struct {
			Diff   string               `json:"diff"`
			Phases []protocol.TodoPhase `json:"phases"`
			Usage  *rawUsage            `json:"usage"`
		}
		// Details differ per tool; fields of another shape are left zero.
		_ = json.Unmarshal(m.Details, &details)
		item.Diff = details.Diff
		if m.ToolName == "task" {
			e.usage = details.Usage
		}
		if m.ToolName == "todo" && details.Phases != nil {
			e.todo = details.Phases
		}
		if m.ToolName == "bash" {
			e.shell = ParseShellRun(m.Details)
			shellOutcome(item, m.Details)
		}
		if m.ToolName == "wait" {
			item.WaitsFor = ParseWait(m.Details)
		}
	case "bashExecution", "pythonExecution":
		item.Kind = protocol.ItemKindShell
		item.Label = m.Command + m.Code
		item.ExitCode, item.Cancelled, item.Excluded = m.ExitCode, m.Cancelled, m.ExcludeFromContext
		item.Blocks = []protocol.Block{textBlock(protocol.BlockTypeText, m.Output)}
	case "fileMention":
		item.Kind = protocol.ItemKindFiles
		for _, file := range m.Files {
			item.Blocks = append(item.Blocks, protocol.Block{Type: protocol.BlockTypeText, Text: file.Path})
		}
	case "custom", "hookMessage":
		if !m.Display {
			return
		}
		item.Kind, item.Label = protocol.ItemKindCustom, m.CustomType
		item.Blocks = e.convert(m.blocks())
	default:
		return
	}
	e.item = item
}

// ParseWait reads what a call of the wait tool waits for from the details of its
// result or of its progress.
func ParseWait(details json.RawMessage) []protocol.WaitedJob {
	var raw struct {
		Jobs []struct {
			ID          string             `json:"id"`
			AgentID     string             `json:"agentUrlId"`
			Type        string             `json:"type"`
			Status      protocol.JobStatus `json:"status"`
			Intent      string             `json:"intent"`
			Label       string             `json:"label"`
			Step        string             `json:"step"`
			StartedAtMs float64            `json:"startedAtMs"`
			DurationMs  float64            `json:"durationMs"`
		} `json:"jobs"`
	}
	_ = json.Unmarshal(details, &raw)
	var jobs []protocol.WaitedJob
	for _, job := range raw.Jobs {
		waited := protocol.WaitedJob{ID: job.ID, Kind: job.Type, Status: job.Status, Title: job.Intent, Command: job.Label}
		if job.Type == "task" && job.AgentID != "" {
			waited.ID = job.AgentID
		}
		if job.Status == protocol.JobStatusRunning && job.Step != job.Label {
			waited.Step = job.Step
		}
		// Only one of them, as the duration differs in every report.
		if job.StartedAtMs > 0 {
			waited.StartedAt = int64(job.StartedAtMs)
		} else {
			waited.DurationMs = int64(job.DurationMs)
		}
		jobs = append(jobs, waited)
	}
	return jobs
}

// shellOutcome moves what omp tells the model at the end of a bash result into
// fields of the item, as omp's own card does. Other notes stay: they say where
// the next command starts or what the output lacks.
func shellOutcome(item *protocol.Item, raw json.RawMessage) {
	var details struct {
		WallTimeMs float64 `json:"wallTimeMs"`
		ExitCode   *int    `json:"exitCode"`
		TimedOut   bool    `json:"timedOut"`
		Async      struct {
			JobID string `json:"jobId"`
		} `json:"async"`
	}
	_ = json.Unmarshal(raw, &details)
	item.DurationMs, item.ExitCode = int64(details.WallTimeMs), details.ExitCode
	item.TimedOut, item.Job = details.TimedOut, details.Async.JobID
	told := func(line string) bool {
		return details.WallTimeMs > 0 && tookNotice.MatchString(line) ||
			details.ExitCode != nil && line == fmt.Sprintf("[exit code %d]", *details.ExitCode) ||
			item.Job != "" && (strings.HasPrefix(line, "[backgrounded as "+item.Job+",") ||
				strings.HasPrefix(line, "[backgrounded as "+item.Job+" "))
	}
	for i := range item.Blocks {
		block := &item.Blocks[i]
		if block.Type != protocol.BlockTypeText {
			continue
		}
		lines := strings.Split(block.Text, "\n")
		found := false
		// Only among the notes at the end; the command may print the same.
		for at := len(lines) - 1; at >= 0; at-- {
			line := lines[at]
			if line != "" && !(strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]")) {
				break
			}
			if told(line) {
				lines, found = slices.Delete(lines, at, at+1), true
			}
		}
		if found {
			block.Text = strings.TrimRight(strings.Join(lines, "\n"), "\n")
		}
	}
}

var tookNotice = regexp.MustCompile(`^\[took \d+\.\d\ds\]$`)

// skillPrompt is what the user typed to start a skill; the entry itself holds
// the expanded skill text.
func skillPrompt(raw *rawEntry) (string, bool) {
	if raw.CustomType != "skill-prompt" || raw.Attribution != "user" {
		return "", false
	}
	var details struct {
		Name   string `json:"name"`
		Args   string `json:"args"`
		Prompt string `json:"prompt"`
		Chip   string `json:"__queueChipText"`
	}
	_ = json.Unmarshal(raw.Details, &details)
	switch {
	case details.Chip != "":
		return details.Chip, true
	case details.Prompt != "":
		return details.Prompt, true
	case details.Name != "":
		return strings.TrimSpace("/skill:" + details.Name + " " + details.Args), true
	}
	return "", false
}

func textBlock(kind protocol.BlockType, text string) protocol.Block {
	return protocol.Block{Type: kind, Text: text}
}

func (e *entry) convert(raw []rawBlock) []protocol.Block {
	blocks := make([]protocol.Block, 0, len(raw))
	for _, b := range raw {
		switch b.Type {
		case "text":
			if strings.TrimSpace(b.Text) != "" {
				blocks = append(blocks, textBlock(protocol.BlockTypeText, b.Text))
			}
		case "thinking":
			kind := protocol.BlockTypeThinking
			if b.Narration {
				kind = protocol.BlockTypeText
			}
			if strings.TrimSpace(b.Thinking) != "" {
				blocks = append(blocks, textBlock(kind, b.Thinking))
			}
		case "image":
			block := protocol.Block{Type: protocol.BlockTypeImage, Mime: b.MimeType}
			if hash, ok := strings.CutPrefix(b.Data, "blob:sha256:"); ok {
				block.Ref = hash
			} else if data, err := base64.StdEncoding.DecodeString(b.Data); err == nil {
				sum := sha256.Sum256(data)
				block.Ref = hex.EncodeToString(sum[:])
				if e.images == nil {
					e.images = map[string][]byte{}
				}
				e.images[block.Ref] = data
			}
			blocks = append(blocks, block)
		case "toolCall":
			blocks = append(blocks, ToolBlock(b.ID, b.Name, b.Intent, b.Arguments))
		}
	}
	return blocks
}

// ToolBlock converts a tool call.
func ToolBlock(id, name, intent string, args json.RawMessage) protocol.Block {
	if intent == "" {
		var named struct {
			I string `json:"i"`
		}
		_ = json.Unmarshal(args, &named)
		intent = named.I
	}
	return protocol.Block{Type: protocol.BlockTypeTool, ToolCallID: id, ToolName: name, Intent: intent, Args: args}
}

// clipArgs cuts the long strings in the arguments of a tool call.
func clipArgs(args json.RawMessage) json.RawMessage {
	var value any
	decoder := json.NewDecoder(bytes.NewReader(args))
	decoder.UseNumber()
	if decoder.Decode(&value) != nil {
		return args
	}
	cut, err := json.Marshal(clipStrings(value))
	if err != nil {
		return args
	}
	return cut
}

func clipStrings(value any) any {
	switch v := value.(type) {
	case string:
		if len(v) > maxArg {
			return clip(v, maxArg) + "…"
		}
	case []any:
		for i := range v {
			v[i] = clipStrings(v[i])
		}
	case map[string]any:
		for key := range v {
			v[key] = clipStrings(v[key])
		}
	}
	return value
}

// Trim cuts the long texts of an item for a page.
func Trim(item protocol.Item) protocol.Item {
	copied := false
	change := func(i int) *protocol.Block {
		if !copied {
			item.Blocks = append([]protocol.Block(nil), item.Blocks...)
			copied = true
		}
		return &item.Blocks[i]
	}
	// Messages people read are sent whole.
	whole := item.Kind == protocol.ItemKindUser || item.Kind == protocol.ItemKindAssistant
	for i, block := range item.Blocks {
		if len(block.Args) > maxArg {
			if cut := clipArgs(block.Args); len(cut) < len(block.Args) {
				changed := change(i)
				changed.Args, changed.Truncated = cut, len(block.Args)
			}
		}
		if len(block.Text) > maxText && !whole {
			changed := change(i)
			changed.Text, changed.Truncated = clip(block.Text, maxText), utf8.RuneCountInString(block.Text)
		}
	}
	if len(item.Diff) > 4*maxText {
		item.Diff, item.DiffTruncated = clip(item.Diff, 4*maxText), true
	}
	return item
}
