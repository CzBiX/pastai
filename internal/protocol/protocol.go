// Package protocol defines the WebSocket protocol between the daemon and its
// clients. web/src/protocol.gen.ts is generated from it (`just generate`).
//
// Text frames carry JSON: a client sends ClientFrame, the server answers with a
// ServerFrame of the same id and pushes ServerFrames with an event name. The
// first client frame must be "auth" or "pair".
//
// Binary frames carry attachments and terminals: one kind byte, a big-endian
// uint32 transfer id, then the data (see the Binary constants).
package protocol

import "encoding/json"

// Version is the protocol version exchanged in the handshake.
const Version = 3

const (
	// BinaryUpload is a client chunk of the upload whose id upload.begin returned.
	BinaryUpload = 1
	// BinaryDownload is a server chunk of the blob.get or files.image request with that id.
	BinaryDownload = 2
	// ChunkSize is the largest payload of one binary frame.
	ChunkSize = 64 * 1024
	// MaxUpload bounds one uploaded attachment.
	MaxUpload = 20 * 1024 * 1024
)

type ClientFrame struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty" tstype:"unknown"`
}

type ServerFrame struct {
	ID     int64  `json:"id,omitempty"`
	Result any    `json:"result,omitempty" tstype:"unknown"`
	Error  *Error `json:"error,omitempty"`
	Event  string `json:"event,omitempty"`
	Data   any    `json:"data,omitempty" tstype:"unknown"`
}

// ErrorCode is the machine-readable reason of a failed request.
type ErrorCode string

const (
	ErrorCodeUnauthorized     ErrorCode = "unauthorized"
	ErrorCodeVersion          ErrorCode = "unsupported_version"
	ErrorCodeBadRequest       ErrorCode = "bad_request"
	ErrorCodeNotFound         ErrorCode = "not_found"
	ErrorCodeInternal         ErrorCode = "internal"
	ErrorCodeSessionInUse     ErrorCode = "session_in_use"
	ErrorCodeSessionBusy      ErrorCode = "session_busy"
	ErrorCodeModelUnavailable ErrorCode = "model_unavailable"
	ErrorCodeAlreadyHandled   ErrorCode = "already_handled"
	// ErrorCodeFileChanged: the file is not the one that was read, or is gone.
	ErrorCodeFileChanged ErrorCode = "file_changed"
	// ErrorCodeTerminalOnly: the command exists only in omp's terminal UI.
	ErrorCodeTerminalOnly ErrorCode = "terminal_only"
)

type Error struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
}

func (e *Error) Error() string { return e.Message }

// Handshake.

type AuthParams struct {
	ProtocolVersion int    `json:"protocolVersion"`
	Credential      string `json:"credential"`
}

type PairParams struct {
	ProtocolVersion int    `json:"protocolVersion"`
	Token           string `json:"token"`
	DeviceName      string `json:"deviceName"`
}

// Hello answers auth and pair.
type Hello struct {
	ProtocolVersion int      `json:"protocolVersion"`
	Capabilities    []string `json:"capabilities"`
	DaemonVersion   string   `json:"daemonVersion"`
	HostID          string   `json:"hostId"`
	// HostName is the name of the computer.
	HostName string `json:"hostName"`
	// HostTitle is what the user calls this host; empty for none.
	HostTitle string `json:"hostTitle,omitempty"`
	HomeDir   string `json:"homeDir"`
	DeviceID  string `json:"deviceId"`
	// Credential is set once, in the answer to pair.
	Credential string `json:"credential,omitempty"`
}

// HostTitle renames the host. It is also the data of the "host" event, which tells
// every client the new title. An empty one goes back to the name of the computer.
type HostTitle struct {
	Title string `json:"title"`
}

// OpenTab is a tab that is open on every device. Which one is shown, and in which
// pane, is up to each device.
type OpenTab struct {
	// Key tells tabs apart. The clients make it up; the daemon only compares it.
	Key  string `json:"key"`
	Kind string `json:"kind"`
	// SessionID is the session of a session tab, or the one whose terminal UI a terminal runs.
	SessionID string `json:"sessionId,omitempty"`
	// Cwd is the workspace a file was opened from, or the directory of a terminal.
	Cwd  string `json:"cwd,omitempty"`
	Path string `json:"path,omitempty"`
	// View and Part are how a file was shown when its tab was opened.
	View       string  `json:"view,omitempty"`
	Part       GitPart `json:"part,omitempty"`
	TerminalID string  `json:"terminalId,omitempty"`
}

// TabList answers tabs.list, and is the data of the "tabs" event, which every client gets.
type TabList struct {
	Tabs []OpenTab `json:"tabs"`
}

// TabsUpdateParams closes and opens tabs, in this order.
type TabsUpdateParams struct {
	Open []TabPlace `json:"open,omitempty"`
	// Close has the keys of tabs.
	Close []string `json:"close,omitempty"`
}

// TabPlace opens a tab, or moves an open one: after the tab with the key After, or
// else before the one with the key Before. With neither a new one goes to the end.
type TabPlace struct {
	Tab    OpenTab `json:"tab"`
	After  string  `json:"after,omitempty"`
	Before string  `json:"before,omitempty"`
}

type Device struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CreatedAt  int64  `json:"createdAt"`
	LastSeenAt int64  `json:"lastSeenAt"`
	Current    bool   `json:"current"`
	Online     bool   `json:"online"`
}

type DeviceParams struct {
	DeviceID string `json:"deviceId"`
}

// Session list.

// SessionStatus is what a session is doing, or how its last turn ended.
type SessionStatus string

const (
	SessionStatusIdle SessionStatus = "idle"
	// SessionStatusStarting: the omp process is being started.
	SessionStatusStarting SessionStatus = "starting"
	SessionStatusWorking  SessionStatus = "working"
	// SessionStatusNeedsInput: an approval, form or other question waits for an answer.
	SessionStatusNeedsInput SessionStatus = "needs_input"
	// SessionStatusInterrupted: the last turn was cut off and can be continued.
	SessionStatusInterrupted SessionStatus = "interrupted"
	// SessionStatusAborted: the user stopped the last turn.
	SessionStatusAborted SessionStatus = "aborted"
	SessionStatusError   SessionStatus = "error"
)

type SessionSummary struct {
	ID    string `json:"id"`
	Cwd   string `json:"cwd"`
	Title string `json:"title"`
	// Preview is the start of the first message, shown while there is no title.
	Preview   string `json:"preview"`
	CreatedAt int64  `json:"createdAt"`
	// ModifiedAt is the time of the last message, not of the last write to the file.
	ModifiedAt int64         `json:"modifiedAt"`
	Status     SessionStatus `json:"status"`
	// TurnStartedAt is when the agent got the message it is working on. Only set
	// while it works.
	TurnStartedAt int64 `json:"turnStartedAt,omitempty"`
	Pinned        bool  `json:"pinned,omitempty"`
	Unread        bool  `json:"unread,omitempty"`
	Archived      bool  `json:"archived,omitempty"`
	// Folded counts older copies of the same conversation this row stands for.
	Folded int `json:"folded,omitempty"`
	// Unsupported: the file has a session version this daemon cannot read.
	Unsupported bool `json:"unsupported,omitempty"`
	// Terminal is set while the session is open in omp's terminal UI, see SessionState.
	Terminal string `json:"terminal,omitempty"`
}

type Workspace struct {
	Path string `json:"path"`
	// Added: the user added it; otherwise it exists because sessions ran there.
	Added bool `json:"added,omitempty"`
}

type SessionList struct {
	Workspaces []Workspace      `json:"workspaces"`
	Sessions   []SessionSummary `json:"sessions"`
}

// SessionListChange is the data of the "sessions" event.
type SessionListChange struct {
	// Workspaces is the whole new list, absent when unchanged.
	Workspaces []Workspace      `json:"workspaces,omitzero"`
	Upserts    []SessionSummary `json:"upserts,omitempty"`
	Removed    []string         `json:"removed,omitempty"`
}

type SessionUpdateParams struct {
	SessionID string `json:"sessionId"`
	Read      *bool  `json:"read,omitempty"`
	Archived  *bool  `json:"archived,omitempty"`
}

type WorkspaceParams struct {
	Path string `json:"path"`
}

type DirListParams struct {
	// Prefix is a path being typed; "~" expands to the home directory.
	Prefix string `json:"prefix"`
}

type DirListResult struct {
	Dirs []string `json:"dirs"`
}

// Transcript.

type ItemKind string

const (
	ItemKindUser      ItemKind = "user"
	ItemKindAssistant ItemKind = "assistant"
	// ItemKindToolResult answers the tool block with the same toolCallId.
	ItemKindToolResult ItemKind = "tool_result"
	// ItemKindShell is a command the user ran themselves.
	ItemKindShell ItemKind = "shell"
	// ItemKindFiles lists files attached with @mentions.
	ItemKindFiles ItemKind = "files"
	// ItemKindCustom is a visible message added by omp or an extension.
	ItemKindCustom ItemKind = "custom"
	// ItemKindContinue marks where an interrupted turn was continued.
	ItemKindContinue      ItemKind = "continue"
	ItemKindCompaction    ItemKind = "compaction"
	ItemKindBranchSummary ItemKind = "branch_summary"
	// ItemKindClear marks a /clear; earlier items are collapsed.
	ItemKindClear ItemKind = "clear"
)

// Item is one transcript entry as the UI shows it.
type Item struct {
	// ID is the omp entry id.
	ID     string   `json:"id"`
	Kind   ItemKind `json:"kind"`
	Time   int64    `json:"time"`
	Blocks []Block  `json:"blocks,omitempty"`
	// Branches are the first items of the branches that part here, oldest first
	// and this item among them; absent without alternatives.
	Branches []string `json:"branches,omitempty"`

	// Assistant messages.
	Model      string `json:"model,omitempty"`
	StopReason string `json:"stopReason,omitempty"`
	Error      string `json:"error,omitempty"`

	// Turn is set on messages of the agent and on what it answers.
	Turn *Turn `json:"turn,omitempty"`
	// Tool results.
	ToolCallID string `json:"toolCallId,omitempty"`
	ToolName   string `json:"toolName,omitempty"`
	IsError    bool   `json:"isError,omitempty"`
	// Diff is omp's line-numbered diff of an edit.
	Diff string `json:"diff,omitempty"`
	// DiffTruncated: session.item returns the rest of Diff.
	DiffTruncated bool `json:"diffTruncated,omitempty"`

	// Results of the bash tool; ExitCode is set when the command failed.
	DurationMs int64 `json:"durationMs,omitempty"`
	TimedOut   bool  `json:"timedOut,omitempty"`
	// Job is the background job the command went on as.
	Job string `json:"job,omitempty"`
	// WaitsFor is set on results of the wait tool, as the wait left the tasks.
	WaitsFor []WaitedJob `json:"waitsFor,omitempty"`

	// Label is the command of a shell item or the custom type of a custom one.
	Label string `json:"label,omitempty"`
	// ExitCode is set on shell items and bash results.
	ExitCode *int `json:"exitCode,omitempty"`
	// Cancelled: a shell item was stopped or ran out of time.
	Cancelled bool `json:"cancelled,omitempty"`
	// Excluded: the model does not see a shell item.
	Excluded bool `json:"excluded,omitempty"`
	// TokensBefore and TokensAfter describe a compaction.
	TokensBefore int64 `json:"tokensBefore,omitempty"`
	TokensAfter  int64 `json:"tokensAfter,omitempty"`
}

// Turn sums up the agent's turn up to an item.
type Turn struct {
	// StartedAt is when the agent got the message, EndedAt when its last reply ended.
	StartedAt int64 `json:"startedAt"`
	EndedAt   int64 `json:"endedAt"`
	// Steps counts the replies.
	Steps int `json:"steps,omitempty"`
	// ModelMs is how long the replies took, TtftMs how long their first tokens did on average.
	ModelMs int64 `json:"modelMs,omitempty"`
	TtftMs  int64 `json:"ttftMs,omitempty"`
	// Rate is the generation speed in tokens per second; 0 when unknown.
	Rate  float64 `json:"rate,omitempty"`
	Usage *Usage  `json:"usage,omitempty"`
}

type BlockType string

const (
	BlockTypeText     BlockType = "text"
	BlockTypeThinking BlockType = "thinking"
	BlockTypeImage    BlockType = "image"
	BlockTypeTool     BlockType = "tool"
)

type Block struct {
	Type BlockType `json:"type"`
	Text string    `json:"text,omitempty"`
	// Truncated is the full length of Text or Args when it was cut; session.item returns the rest.
	Truncated int `json:"truncated,omitempty"`

	// Images: Ref is passed to blob.get.
	Ref  string `json:"ref,omitempty"`
	Mime string `json:"mime,omitempty"`

	// Tool calls. Args is the arguments object; while the call
	// is still streaming it is absent and Text holds the partial JSON.
	ToolCallID string          `json:"toolCallId,omitempty"`
	ToolName   string          `json:"toolName,omitempty"`
	Intent     string          `json:"intent,omitempty"`
	Args       json.RawMessage `json:"args,omitempty" tstype:"{ [key: string]: unknown }"`
}

// Live is the assistant message being streamed.
type Live struct {
	ID     string  `json:"id"`
	Time   int64   `json:"time"`
	Blocks []Block `json:"blocks"`
}

// ToolRun is a tool call being executed.
type ToolRun struct {
	ToolCallID string `json:"toolCallId"`
	ToolName   string `json:"toolName"`
	StartedAt  int64  `json:"startedAt"`
	// Text is the end of the output so far.
	Text string `json:"text,omitempty"`
	// Step grows when a bash command got further; session.command shows where it is.
	Step int `json:"step,omitempty"`
	// WaitsFor is set for the wait tool.
	WaitsFor []WaitedJob `json:"waitsFor,omitempty"`
}

// WaitedJob is a background task or subagent that a call of the wait tool waits
// for. The call has no arguments that name it. omp does not say when the wait is
// for a service or a message.
type WaitedJob struct {
	// ID is that of the Job, or of the Subagent when Kind is "task".
	ID string `json:"id"`
	// Kind is the tool that started it.
	Kind   string    `json:"kind"`
	Status JobStatus `json:"status"`
	// Title is what the agent says it is for.
	Title string `json:"title,omitempty"`
	// Command is the command line, or what else describes the job.
	Command string `json:"command,omitempty"`
	// Step is the part of the command that runs.
	Step string `json:"step,omitempty"`
	// StartedAt is set while both it and the wait go on, DurationMs otherwise.
	StartedAt  int64 `json:"startedAt,omitempty"`
	DurationMs int64 `json:"durationMs,omitempty"`
}

// Shell is a command the user runs with `!`. It goes away when the transcript has it.
type Shell struct {
	ID      string `json:"id"`
	Command string `json:"command"`
	// Excluded: the model does not see it.
	Excluded  bool  `json:"excluded,omitempty"`
	StartedAt int64 `json:"startedAt"`
	// EndedAt is set while it waits for the end of the turn, to be recorded.
	EndedAt   int64 `json:"endedAt,omitempty"`
	ExitCode  *int  `json:"exitCode,omitempty"`
	Cancelled bool  `json:"cancelled,omitempty"`
	// Output is the end of what it printed.
	Output string `json:"output,omitempty"`
}

type SubagentStatus string

const (
	SubagentStatusPending   SubagentStatus = "pending"
	SubagentStatusRunning   SubagentStatus = "running"
	SubagentStatusCompleted SubagentStatus = "completed"
	SubagentStatusFailed    SubagentStatus = "failed"
	// SubagentStatusAborted: it was stopped, or its process ended.
	SubagentStatusAborted SubagentStatus = "aborted"
)

// Subagent is an agent that another one started with the task tool. Its own
// conversation is a read-only session with the id "<session id>/<subagent id>".
type Subagent struct {
	// ID is the name omp knows it by; "Parent.Child" when a subagent started it.
	ID string `json:"id"`
	// Agent is the name of its definition, e.g. "task" or "scout".
	Agent  string         `json:"agent,omitempty"`
	Status SubagentStatus `json:"status"`
	// Task says in a line what it was asked to do.
	Task string `json:"task,omitempty"`
	// ToolCallID is the call of the task tool that started it.
	ToolCallID string `json:"toolCallId,omitempty"`
	// Model is "<provider>/<id>", with ":<thinking level>" when that was set.
	Model string `json:"model,omitempty"`
	// Activity is what it is doing while it runs.
	Activity string `json:"activity,omitempty"`
	// Retry is set while it waits to repeat a failed request. omp does not tell its UsageLimit.
	Retry     *Retry `json:"retry,omitempty"`
	StartedAt int64  `json:"startedAt"`
	EndedAt   int64  `json:"endedAt,omitempty"`
	// Tools counts its tool calls. This and what follows is 0 when unknown: only
	// the omp process that ran it tells.
	Tools int `json:"tools,omitempty"`
	// Tokens leaves out what was read from the cache.
	Tokens int64   `json:"tokens,omitempty"`
	Cost   float64 `json:"cost,omitempty"`
}

type JobStatus string

const (
	JobStatusRunning   JobStatus = "running"
	JobStatusCompleted JobStatus = "completed"
	JobStatusFailed    JobStatus = "failed"
	JobStatusCancelled JobStatus = "cancelled"
)

// Job is a background task: a tool call that goes on while the agent does other
// things. Subagents have their own list. omp forgets a job some time after it ended.
type Job struct {
	ID string `json:"id"`
	// Kind is the tool, e.g. "bash" or "eval".
	Kind   string    `json:"kind"`
	Status JobStatus `json:"status"`
	// Title is what the agent says it is for.
	Title string `json:"title,omitempty"`
	// Command is the command line, or what else describes the job.
	Command string `json:"command,omitempty"`
	// Owner is the subagent that started it; empty for the session's own agent.
	Owner     string `json:"owner,omitempty"`
	StartedAt int64  `json:"startedAt"`
	EndedAt   int64  `json:"endedAt,omitempty"`
	// ExitCode is set when a command failed.
	ExitCode int `json:"exitCode,omitempty"`
	// Output is the end of what it printed.
	Output string `json:"output,omitempty"`
}

type ServiceStatus string

const (
	ServiceStatusStarting   ServiceStatus = "starting"
	ServiceStatusRunning    ServiceStatus = "running"
	ServiceStatusReady      ServiceStatus = "ready"
	ServiceStatusRestarting ServiceStatus = "restarting"
	ServiceStatusStopping   ServiceStatus = "stopping"
	ServiceStatusExited     ServiceStatus = "exited"
	ServiceStatusFailed     ServiceStatus = "failed"
)

// Service is a named process that omp's own daemon runs for a project. All
// sessions of the project share it, and it goes on when their processes end.
type Service struct {
	ID     string        `json:"id"`
	Name   string        `json:"name"`
	Status ServiceStatus `json:"status"`
	// Command is the command line as the agent wrote it.
	Command string `json:"command,omitempty"`
	// Owner is the ID of the session or subagent that started it, when omp knows.
	Owner string `json:"owner,omitempty"`
	// Other is set when another conversation started it. Such a service is listed
	// only while it runs.
	Other     bool  `json:"other,omitempty"`
	StartedAt int64 `json:"startedAt"`
	EndedAt   int64 `json:"endedAt,omitempty"`
	// ExitCode is left out when the service was stopped.
	ExitCode int `json:"exitCode,omitempty"`
	Restarts int `json:"restarts,omitempty"`
}

type RequestKind string

const (
	RequestKindSelect  RequestKind = "select"
	RequestKindConfirm RequestKind = "confirm"
	RequestKindInput   RequestKind = "input"
	RequestKindEditor  RequestKind = "editor"
	RequestKindForm    RequestKind = "form"
)

type RequestOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Checked     bool   `json:"checked,omitempty"`
	// Marked options are choices; unmarked ones after them are actions.
	Marked bool `json:"marked,omitempty"`
}

// Request is a question omp waits on.
type Request struct {
	ID    string      `json:"id"`
	Kind  RequestKind `json:"kind"`
	Title string      `json:"title,omitempty"`
	// Approval: the select asks for a permission.
	Approval   bool            `json:"approval,omitempty"`
	ToolCallID string          `json:"toolCallId,omitempty"`
	Options    []RequestOption `json:"options,omitempty"`
	Marker     string          `json:"marker,omitempty" tstype:"'radio' | 'checkbox'"`
	Initial    int             `json:"initial,omitempty"`
	// Plan is the text of the plan a plan approval asks about.
	Plan        string `json:"plan,omitempty"`
	Message     string `json:"message,omitempty"`
	Placeholder string `json:"placeholder,omitempty"`
	Prefill     string `json:"prefill,omitempty"`
	Secret      bool   `json:"secret,omitempty"`
	HTML        string `json:"html,omitempty"`
	// ExpiresAt is when omp stops waiting, 0 when it waits forever.
	ExpiresAt int64 `json:"expiresAt,omitempty"`
}

type ModelRef struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Name     string `json:"name"`
}

type Queue struct {
	Steering []string `json:"steering"`
	FollowUp []string `json:"followUp"`
	// LiveSteered counts leading Steering entries the agent already took.
	LiveSteered int `json:"liveSteered,omitempty"`
}

type TodoTask struct {
	Content string `json:"content"`
	Status  string `json:"status" tstype:"'pending' | 'in_progress' | 'completed' | 'abandoned'"`
}

type TodoPhase struct {
	Name  string     `json:"name"`
	Tasks []TodoTask `json:"tasks"`
}

type ContextUsage struct {
	Tokens int64 `json:"tokens"`
	// Window is 0 when unknown.
	Window int64 `json:"window,omitempty"`
}

// ContextBreakdown is a snapshot of the context budget and estimated occupancy.
type ContextBreakdown struct {
	Window     int64             `json:"window"`
	Used       int64             `json:"used"`
	Available  int64             `json:"available"`
	Reserved   int64             `json:"reserved"`
	Categories []ContextCategory `json:"categories"`
}

type ContextCategory struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Tokens int64  `json:"tokens"`
}

// Usage is what requests to models spent, those of subagents included.
type Usage struct {
	// Input excludes what was read from or written to the cache.
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	CacheRead  int64 `json:"cacheRead"`
	CacheWrite int64 `json:"cacheWrite"`
	// Cost is in US dollars; 0 when the model has no price.
	Cost float64 `json:"cost,omitempty"`
	// CacheHit is the share (0 to 1) of prompt tokens the agent's own requests
	// read from the cache; 0 when none were.
	CacheHit float64 `json:"cacheHit,omitempty"`
}

// AccountLimits are the usage limits of one account at a provider.
type AccountLimits struct {
	// Provider is a model's provider, e.g. "anthropic".
	Provider string       `json:"provider"`
	Name     string       `json:"name,omitempty"`
	Limits   []UsageLimit `json:"limits"`
	// FetchedAt is when omp got the limits from the provider; 0 when unknown.
	FetchedAt int64 `json:"fetchedAt,omitempty"`
}

type UsageLimit struct {
	Label string `json:"label"`
	// Window is omp's id of the period the limit is for, e.g. "5h" or "monthly".
	Window string `json:"window,omitempty"`
	// Used is a share: 1 is all of the limit.
	Used float64 `json:"used"`
	// ResetsAt is 0 when unknown.
	ResetsAt int64 `json:"resetsAt,omitempty"`
}

type LimitsResult struct {
	Accounts []AccountLimits `json:"accounts"`
}

type AdvisorStatus string

const (
	AdvisorStatusRunning AdvisorStatus = "running"
	// AdvisorStatusPaused: turned off in the list of advisors.
	AdvisorStatusPaused         AdvisorStatus = "paused"
	AdvisorStatusQuotaExhausted AdvisorStatus = "quota_exhausted"
	AdvisorStatusError          AdvisorStatus = "error"
	AdvisorStatusNoModel        AdvisorStatus = "no_model"
)

// Advisor is a second model that reviews each turn, as get_state of omp reports it.
type Advisor struct {
	Name   string        `json:"name"`
	Status AdvisorStatus `json:"status"`
	// Model is absent when the advisor does not run.
	Model *ModelRef `json:"model,omitempty"`
}

// Retry is a wait before a failed request to the model is sent again.
type Retry struct {
	// At is when it is sent again. omp can do so earlier, when the user signs in to another account.
	At int64 `json:"at"`
	// Attempt counts from 1.
	Attempt     int `json:"attempt"`
	MaxAttempts int `json:"maxAttempts"`
	// UsageLimit: the quota of the account is used up, so that the wait can take hours or days.
	UsageLimit bool   `json:"usageLimit,omitempty"`
	Error      string `json:"error"`
}

type SessionState struct {
	Title  string        `json:"title"`
	Cwd    string        `json:"cwd"`
	Status SessionStatus `json:"status"`
	// Running: the session has an omp process.
	Running bool `json:"running,omitempty"`
	// HeldElsewhere: another omp process owns the session, so it is read-only here.
	HeldElsewhere bool `json:"heldElsewhere,omitempty"`
	// Terminal is the terminal that omp's terminal UI runs in with this session. Until
	// it ends the session is read-only here.
	Terminal string `json:"terminal,omitempty"`
	// ModelMissing: the session's model is unavailable; pick another to open it.
	ModelMissing   string    `json:"modelMissing,omitempty"`
	Model          *ModelRef `json:"model,omitempty"`
	Thinking       string    `json:"thinking,omitempty"`
	ThinkingLevels []string  `json:"thinkingLevels,omitempty"`
	PlanMode       bool      `json:"planMode,omitempty"`
	// Advisors review the turns; empty while the advisor is off or omp does not run.
	Advisors []Advisor     `json:"advisors,omitempty"`
	Queue    Queue         `json:"queue"`
	Todo     []TodoPhase   `json:"todo,omitempty"`
	Context  *ContextUsage `json:"context,omitempty"`
	// Usage covers the whole session, abandoned branches included; its CacheHit
	// starts over at a compaction or /clear. Absent until a model answered.
	Usage *Usage `json:"usage,omitempty"`
	// Activity names a wait other than the model: a compaction.
	Activity string `json:"activity,omitempty"`
	// Retry is set while omp waits to repeat a failed request.
	Retry *Retry `json:"retry,omitempty"`
	// Intent says what the agent is doing, in its own words, while it works and
	// thinks, or what it waits for: background work or a review by advisors.
	Intent string `json:"intent,omitempty"`
	// Subagent is set when this is the conversation of one, which is read-only.
	Subagent *Subagent `json:"subagent,omitempty"`
	// Predictions are messages the user may send next, most likely first.
	Predictions []string `json:"predictions,omitempty"`
}

// Cursor is a position in a session's event stream. Epoch changes when the
// daemon restarts or drops the session from memory.
type Cursor struct {
	Epoch string `json:"epoch"`
	Seq   int64  `json:"seq"`
}

// Page is a run of transcript items, oldest first.
type Page struct {
	Items   []Item `json:"items"`
	HasMore bool   `json:"hasMore"`
}

// Snapshot is everything a client needs to show a session; events after its
// cursor continue from it without a gap.
type Snapshot struct {
	Cursor   Cursor       `json:"cursor"`
	Page     Page         `json:"page"`
	State    SessionState `json:"state"`
	Live     *Live        `json:"live,omitempty"`
	Tools    []ToolRun    `json:"tools,omitempty"`
	Shells   []Shell      `json:"shells,omitempty"`
	Requests []Request    `json:"requests,omitempty"`
	// Agents are all subagents of the session, the first started first.
	Agents []Subagent `json:"agents,omitempty"`
	Jobs   []Job      `json:"jobs,omitempty"`
	// Services are those of the project, not only of this session.
	Services []Service `json:"services,omitempty"`
	// ServicesError is why they cannot be read.
	ServicesError string `json:"servicesError,omitempty"`
	// Rate is how many tokens per second the model generates, or last did; 0
	// when unknown.
	Rate float64 `json:"rate,omitempty"`
	// Btw is the side question on screen.
	Btw *BtwTopic `json:"btw,omitempty"`
}

type BtwStatus string

const (
	BtwStatusRunning   BtwStatus = "running"
	BtwStatusComplete  BtwStatus = "complete"
	BtwStatusCancelled BtwStatus = "cancelled"
	BtwStatusError     BtwStatus = "error"
	// BtwStatusInterrupted: omp ended while it answered.
	BtwStatusInterrupted BtwStatus = "interrupted"
)

// BtwTopic is a side question (/btw) and its follow-ups. It is no part of the
// conversation; omp keeps it beside the session file.
type BtwTopic struct {
	ID string `json:"id"`
	// Turns has at least one; only the last can be running.
	Turns []BtwTurn `json:"turns"`
}

type BtwTurn struct {
	Question string `json:"question"`
	// Answer may hold an <inject> block: a message drafted for the conversation.
	Answer string    `json:"answer"`
	Status BtwStatus `json:"status"`
	Error  string    `json:"error,omitempty"`
	Time   int64     `json:"time"`
	// Inject is the drafted message when it can be sent. It is known only for
	// answers given since the daemon started.
	Inject string `json:"inject,omitempty"`
	// Sent: Inject was sent.
	Sent bool `json:"sent,omitempty"`
}

type SubscribeParams struct {
	SessionID string `json:"sessionId"`
	// Cursor resumes after the last event the client applied.
	Cursor *Cursor `json:"cursor,omitempty"`
}

type SubscribeResult struct {
	// Snapshot is absent when the missed events follow instead.
	Snapshot *Snapshot `json:"snapshot,omitempty"`
}

type SessionEventType string

const (
	// SessionEventTypeItems appends items to the transcript.
	SessionEventTypeItems SessionEventType = "items"
	// SessionEventTypeReset replaces the transcript with page.
	SessionEventTypeReset SessionEventType = "reset"
	// SessionEventTypeLive starts, replaces or (live absent) ends the streamed message.
	SessionEventTypeLive SessionEventType = "live"
	// SessionEventTypeBlock sets one block of the streamed message.
	SessionEventTypeBlock SessionEventType = "block"
	// SessionEventTypeDelta appends text to one block of the streamed message.
	SessionEventTypeDelta   SessionEventType = "delta"
	SessionEventTypeTool    SessionEventType = "tool"
	SessionEventTypeToolEnd SessionEventType = "tool_end"
	// SessionEventTypeShell adds or updates a command of the user, and shell_end drops the one named by requestId.
	SessionEventTypeShell    SessionEventType = "shell"
	SessionEventTypeShellEnd SessionEventType = "shell_end"
	SessionEventTypeState    SessionEventType = "state"
	SessionEventTypeRequest  SessionEventType = "request"
	// SessionEventTypeRequestDone withdraws a request: it was answered or omp gave up on it.
	SessionEventTypeRequestDone SessionEventType = "request_done"
	SessionEventTypeNotice      SessionEventType = "notice"
	// SessionEventTypeEditorText puts text into the composer.
	SessionEventTypeEditorText SessionEventType = "editor_text"
	// SessionEventTypeRate changes the generation speed; no rate when it is unknown.
	SessionEventTypeRate SessionEventType = "rate"
	// SessionEventTypeAgents adds or updates subagents.
	SessionEventTypeAgents SessionEventType = "agents"
	// SessionEventTypeJobs adds or updates background jobs, and drops those in removed.
	SessionEventTypeJobs SessionEventType = "jobs"
	// SessionEventTypeServices replaces the list of services and servicesError; what is absent is gone.
	SessionEventTypeServices SessionEventType = "services"
	// SessionEventTypeBtw shows a side question, or (btw absent) puts it away.
	SessionEventTypeBtw SessionEventType = "btw"
	// SessionEventTypeBtwDelta appends text to the last answer of the side question.
	SessionEventTypeBtwDelta SessionEventType = "btw_delta"
	// SessionEventTypeMoved: the conversation continues in another session.
	SessionEventTypeMoved SessionEventType = "moved"
)

// SessionEvent is the data of the "session" event.
type SessionEvent struct {
	SessionID string           `json:"sessionId"`
	Seq       int64            `json:"seq"`
	Type      SessionEventType `json:"type"`

	Rate          float64       `json:"rate,omitempty"`
	Items         []Item        `json:"items,omitempty"`
	Page          *Page         `json:"page,omitempty"`
	Live          *Live         `json:"live,omitempty"`
	Index         int           `json:"index,omitempty"`
	Block         *Block        `json:"block,omitempty"`
	Text          string        `json:"text,omitempty"`
	Tool          *ToolRun      `json:"tool,omitempty"`
	Shell         *Shell        `json:"shell,omitempty"`
	State         *SessionState `json:"state,omitempty"`
	Request       *Request      `json:"request,omitempty"`
	RequestID     string        `json:"requestId,omitempty"`
	Notice        *Notice       `json:"notice,omitempty"`
	Btw           *BtwTopic     `json:"btw,omitempty"`
	Agents        []Subagent    `json:"agents,omitempty"`
	Jobs          []Job         `json:"jobs,omitempty"`
	Services      []Service     `json:"services,omitempty"`
	ServicesError string        `json:"servicesError,omitempty"`
	Removed       []string      `json:"removed,omitempty"`
	// NewSessionID is where a moved conversation went; empty when it was deleted and nothing goes on.
	NewSessionID string     `json:"newSessionId,omitempty"`
	Reason       MoveReason `json:"reason,omitempty"`
}

type MoveReason string

const (
	// MoveReasonCommand: a fork, branch or slash command switched sessions.
	MoveReasonCommand MoveReason = "command"
	// MoveReasonTakenOver: another omp process owns the original session.
	MoveReasonTakenOver MoveReason = "taken_over"
	// MoveReasonDeleted: the original session was deleted.
	MoveReasonDeleted MoveReason = "deleted"
)

type Notice struct {
	Level string `json:"level" tstype:"'info' | 'warning' | 'error'"`
	Text  string `json:"text"`
	URL   string `json:"url,omitempty"`
}

// Session commands.

type SessionParams struct {
	SessionID string `json:"sessionId"`
}

type CreateParams struct {
	Cwd string `json:"cwd"`
}

type HistoryParams struct {
	SessionID string `json:"sessionId"`
	// Before is the id of the oldest item the client has.
	Before string `json:"before"`
	Limit  int    `json:"limit,omitempty"`
	// From is the id of an older item: the page then starts there, whatever Limit is.
	From string `json:"from,omitempty"`
}

// ImagesResult lists the images of the shown branch, oldest first.
type ImagesResult struct {
	Images []SessionImage `json:"images"`
}

// SessionImage is an image and where the conversation shows it.
type SessionImage struct {
	// Ref is passed to blob.get.
	Ref string `json:"ref"`
	// ItemID is the message with the image; for a tool result, the one with the call.
	ItemID string   `json:"itemId"`
	Kind   ItemKind `json:"kind"`
	Time   int64    `json:"time"`
	// Images of tool results.
	ToolCallID string `json:"toolCallId,omitempty"`
	ToolName   string `json:"toolName,omitempty"`
	Intent     string `json:"intent,omitempty"`
}

type ItemParams struct {
	SessionID string `json:"sessionId"`
	ItemID    string `json:"itemId"`
}

type CommandParams struct {
	SessionID  string `json:"sessionId"`
	ToolCallID string `json:"toolCallId"`
}

type AgentParams struct {
	SessionID string `json:"sessionId"`
	AgentID   string `json:"agentId"`
}

type ServiceParams struct {
	SessionID string `json:"sessionId"`
	ServiceID string `json:"serviceId"`
}

type ServiceLogsParams struct {
	SessionID string `json:"sessionId"`
	ServiceID string `json:"serviceId"`
	// Cursor is that of the last answer. With it the answer waits, for a limited
	// time, until there is more output or the service ended.
	Cursor *int64 `json:"cursor,omitempty"`
}

type ServiceLogsResult struct {
	// Text is the end of the output; it may hold terminal escapes.
	Text string `json:"text"`
	// Cursor is how much the service has written since it was started last.
	Cursor int64 `json:"cursor"`
}

type JobParams struct {
	SessionID string `json:"sessionId"`
	JobID     string `json:"jobId"`
}

// ShellView is the command of a bash call as omp's shell engine reads it.
type ShellView struct {
	// Command is the original, in full.
	Command string `json:"command"`
	// Cwd is where it ran, relative to the session's directory if inside; empty
	// when that is the same or part of Rows.
	Cwd  string     `json:"cwd,omitempty"`
	Rows []ShellRow `json:"rows"`
	// Omitted is how many rows were left out at the end.
	Omitted int `json:"omitted,omitempty"`
}

type ShellRow struct {
	Depth    int            `json:"depth"`
	Segments []ShellSegment `json:"segments"`
	Failed   bool           `json:"failed,omitempty"`
	// Active: this is what runs now.
	Active  bool          `json:"active,omitempty"`
	Effects []ShellEffect `json:"effects,omitempty"`
	// Meta is the exit code, time and count of what ran.
	Meta   string       `json:"meta,omitempty"`
	Values []ShellValue `json:"values,omitempty"`
}

type ShellSegment struct {
	Text string `json:"text"`
	// Style holds omp's token names, separated by spaces.
	Style string `json:"style,omitempty"`
	// Title is the original text of something shortened.
	Title  string `json:"title,omitempty"`
	Failed bool   `json:"failed,omitempty"`
	// Dim: not running while something else is, or skipped.
	Dim bool `json:"dim,omitempty"`
}

// ShellEffect is a guess at what a command does beyond printing.
type ShellEffect struct {
	// Kind is network, write, destructive, secret, privilege or background.
	Kind  string `json:"kind"`
	Label string `json:"label"`
	Why   string `json:"why"`
}

// ShellValue is a variable's value where it was last set.
type ShellValue struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type PromptParams struct {
	SessionID string `json:"sessionId"`
	Text      string `json:"text"`
	// Uploads are ids returned by upload.begin, in order.
	Uploads []uint32 `json:"uploads,omitempty"`
	// FollowUp queues the message until the agent finishes instead of steering it.
	FollowUp bool `json:"followUp,omitempty"`
	// Columns is how wide the output of a shell command (`!`) can be.
	Columns int `json:"columns,omitempty"`
}

type PromptResult struct {
	// Local: a slash or shell command that starts no turn.
	Local bool `json:"local,omitempty"`
	// SessionID is the session to go on in, when the command opened another one.
	SessionID string `json:"sessionId,omitempty"`
}

type BtwAskParams struct {
	SessionID string `json:"sessionId"`
	// TopicID continues a topic; empty starts a new one.
	TopicID  string `json:"topicId,omitempty"`
	Question string `json:"question"`
}

type BtwParams struct {
	SessionID string `json:"sessionId"`
	TopicID   string `json:"topicId"`
}

// BtwHistoryResult holds the session's side questions, newest first.
type BtwHistoryResult struct {
	Topics []BtwTopic `json:"topics"`
}

// AbortResult holds queued messages taken back by the interruption.
type AbortResult struct {
	Restored []RestoredMessage `json:"restored,omitempty"`
}

// RestoredMessage is a message taken back, for the composer.
type RestoredMessage struct {
	Text   string          `json:"text"`
	Images []RestoredImage `json:"images,omitempty"`
}

// DequeueResult holds the images of a message taken out of the queue.
type DequeueResult struct {
	Images []RestoredImage `json:"images,omitempty"`
	// ImagesDropped: its images were too large to return.
	ImagesDropped bool `json:"imagesDropped,omitempty"`
}

type RestoredImage struct {
	Mime string `json:"mime"`
	// Data is base64.
	Data string `json:"data"`
}

// AnswerParams answers a Request; exactly one answer field is set.
type AnswerParams struct {
	SessionID string  `json:"sessionId"`
	RequestID string  `json:"requestId"`
	Value     *string `json:"value,omitempty"`
	Confirmed *bool   `json:"confirmed,omitempty"`
	// Data is the submitted form.
	Data      map[string]json.RawMessage `json:"data,omitempty" tstype:"{ [key: string]: unknown }"`
	Cancelled bool                       `json:"cancelled,omitempty"`
}

type QueueParams struct {
	SessionID string `json:"sessionId"`
	Message   string `json:"message"`
	Queue     string `json:"queue" tstype:"'steering' | 'followUp'"`
}

type ModelsParams struct {
	SessionID string `json:"sessionId"`
	Query     string `json:"query,omitempty"`
	// Filters of the model list; the roles listed by an `@` query ignore them.
	Provider  string `json:"provider,omitempty"`
	Reasoning bool   `json:"reasoning,omitempty"`
	Images    bool   `json:"images,omitempty"`
}

// ModelPrice is in US dollars per million tokens.
type ModelPrice struct {
	Input  float64 `json:"input"`
	Output float64 `json:"output"`
}

type ModelRow struct {
	Provider string   `json:"provider"`
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Role     string   `json:"role,omitempty"`
	Roles    []string `json:"roles,omitempty"`
	Current  bool     `json:"current,omitempty"`
	// OverContext: the conversation does not fit the model's window.
	OverContext bool `json:"overContext,omitempty"`
	// Window is the size of the context in tokens.
	Window int `json:"window,omitempty"`
	// Efforts are the thinking levels that a mention of the model can ask for.
	Efforts []string `json:"efforts,omitempty"`
	// Intelligence is omp's score of the model.
	Intelligence int `json:"intelligence,omitempty"`
	// Price is absent when it is zero or unknown; omp does not tell which.
	Price *ModelPrice `json:"price,omitempty"`
}

type ModelProvider struct {
	ID string `json:"id"`
	// Count is the number of models that match the query and the other filters.
	Count int `json:"count"`
}

type ModelsResult struct {
	Rows []ModelRow `json:"rows"`
	// Providers lists every provider with models, also those without a match.
	Providers []ModelProvider `json:"providers"`
	// Recent counts leading rows of the recently used block.
	Recent int `json:"recent"`
	Total  int `json:"total"`
}

type SetModelParams struct {
	SessionID string `json:"sessionId"`
	Provider  string `json:"provider"`
	ModelID   string `json:"modelId"`
	Role      string `json:"role,omitempty"`
}

type SetThinkingParams struct {
	SessionID string `json:"sessionId"`
	Level     string `json:"level"`
}

type SlashCommand struct {
	Name        string            `json:"name"`
	Aliases     []string          `json:"aliases,omitempty"`
	Description string            `json:"description,omitempty"`
	Hint        string            `json:"hint,omitempty"`
	Subcommands []SlashSubcommand `json:"subcommands,omitempty"`
}

type SlashSubcommand struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}

type PredictWordParams struct {
	SessionID string `json:"sessionId"`
	// Text is the draft up to the caret, which ends its line.
	Text string `json:"text"`
}

type PredictWordResult struct {
	// Suffix completes the last word; empty when nothing fits.
	Suffix string `json:"suffix"`
}

type AcceptWordParams struct {
	SessionID string `json:"sessionId"`
	Text      string `json:"text"`
	Suffix    string `json:"suffix"`
}

type CommandsResult struct {
	Commands []SlashCommand `json:"commands"`
}

type RenameParams struct {
	SessionID string `json:"sessionId"`
	// Title is the new title; empty asks omp to generate one.
	Title string `json:"title"`
}

type ForkParams struct {
	SessionID string `json:"sessionId"`
	// ItemID is the reply the copy ends with; empty copies the whole session.
	ItemID string `json:"itemId,omitempty"`
}

type ForkResult struct {
	SessionID string `json:"sessionId"`
}

// Attachments.

type UploadParams struct {
	Size int    `json:"size"`
	Mime string `json:"mime"`
}

type UploadResult struct {
	UploadID uint32 `json:"uploadId"`
}

type UploadFinishParams struct {
	UploadID uint32 `json:"uploadId"`
}

// BlobParams names an image: the ref of an image block, or a path (relative to
// the session's directory) that a form shows.
type BlobParams struct {
	SessionID string `json:"sessionId"`
	Ref       string `json:"ref,omitempty"`
	Path      string `json:"path,omitempty"`
}

// BlobResult is followed by Size bytes in binary frames with the request's id.
type BlobResult struct {
	Size int    `json:"size"`
	Mime string `json:"mime"`
}

// Files and git changes.

const (
	// MaxEditable bounds a file that can be edited: its text has to fit in a client frame.
	MaxEditable = 512 * 1024
	// MaxText bounds a file whose text is shown.
	MaxText = 2 * 1024 * 1024
)

// FileParams names a file or directory. Cwd is absolute; Path is relative to it or absolute.
type FileParams struct {
	Cwd  string `json:"cwd"`
	Path string `json:"path"`
}

type FileKind string

const (
	FileKindDirectory FileKind = "directory"
	FileKindFile      FileKind = "file"
	// FileKindOther is a broken link, a socket or the like.
	FileKindOther FileKind = "other"
)

type FileEntry struct {
	Name string `json:"name"`
	// Kind is that of the target of a symlink.
	Kind    FileKind `json:"kind"`
	Symlink bool     `json:"symlink,omitempty"`
	// Ignored by git.
	Ignored bool `json:"ignored,omitempty"`
}

type FileListResult struct {
	// Entries has directories first.
	Entries []FileEntry `json:"entries"`
	// Truncated: the directory has more entries.
	Truncated bool `json:"truncated,omitempty"`
}

type FileSearchParams struct {
	Cwd   string `json:"cwd"`
	Query string `json:"query"`
}

type FileSearchResult struct {
	// Paths are relative to the directory, the best match first.
	Paths []string `json:"paths"`
	// Truncated: the directory has more files than were searched.
	Truncated bool `json:"truncated,omitempty"`
}

// FileMention is a file or directory that a message can name with an @.
type FileMention struct {
	// Path is relative to the directory of the session, or starts as the query does.
	Path      string `json:"path"`
	Directory bool   `json:"directory,omitempty"`
	// Changed: it has uncommitted changes.
	Changed bool `json:"changed,omitempty"`
}

type FileMentionResult struct {
	// Entries has the best match first.
	Entries []FileMention `json:"entries"`
	// Truncated: there is more than was listed or searched.
	Truncated bool `json:"truncated,omitempty"`
}

type FileReadParams struct {
	Cwd  string `json:"cwd"`
	Path string `json:"path"`
	// Known is a revision the client has: while it is current, the answer leaves out the text.
	Known string `json:"known,omitempty"`
}

type ContentKind string

const (
	ContentKindText ContentKind = "text"
	// ContentKindImage: files.image returns it.
	ContentKindImage  ContentKind = "image"
	ContentKindBinary ContentKind = "binary"
	// ContentKindLarge is a file too large to show.
	ContentKindLarge ContentKind = "large"
)

// ReadOnly says why a text cannot be edited here.
type ReadOnly string

const (
	ReadOnlySize       ReadOnly = "size"
	ReadOnlyEncoding   ReadOnly = "encoding"
	ReadOnlyPermission ReadOnly = "permission"
)

type FileContent struct {
	Kind ContentKind `json:"kind"`
	Size int64       `json:"size"`
	// Revision identifies the content of a text or image.
	Revision string `json:"revision,omitempty"`
	// Unchanged: the content is that of the known revision, and Text is left out.
	Unchanged bool   `json:"unchanged,omitempty"`
	Text      string `json:"text,omitempty"`
	// CRLF: every line ends with CR LF on disk; Text has LF.
	CRLF     bool     `json:"crlf,omitempty"`
	ReadOnly ReadOnly `json:"readOnly,omitempty"`
}

type FileWriteParams struct {
	Cwd  string `json:"cwd"`
	Path string `json:"path"`
	Text string `json:"text"`
	// Revision is the content the text is based on; when the file has another one, nothing is written.
	Revision string `json:"revision"`
	// CRLF is that of the content the text is based on.
	CRLF bool `json:"crlf,omitempty"`
	// Overwrite writes whatever the file has become, even when it is gone.
	Overwrite bool `json:"overwrite,omitempty"`
}

type FileWriteResult struct {
	Revision string `json:"revision"`
	Size     int64  `json:"size"`
}

// GitBase is what changes are compared with.
type GitBase string

const (
	// GitBaseHead shows uncommitted changes.
	GitBaseHead GitBase = "head"
	// GitBaseBranch shows everything since the branch left the default branch.
	GitBaseBranch GitBase = "branch"
)

type GitStatusParams struct {
	Cwd  string  `json:"cwd"`
	Base GitBase `json:"base,omitempty"`
}

// GitPart is one side of the uncommitted changes.
type GitPart string

const (
	GitPartStaged   GitPart = "staged"
	GitPartUnstaged GitPart = "unstaged"
)

// GitPathsParams names changes to stage, unstage or discard. A path that has
// no such change any more is left alone.
type GitPathsParams struct {
	Cwd string `json:"cwd"`
	// Paths are relative to the root of the repository. None stages everything
	// but conflicts, or unstages everything; discarding needs them.
	Paths []string `json:"paths,omitempty"`
}

type GitRefsParams struct {
	Cwd string `json:"cwd"`
}

type GitCommit struct {
	// Hash is abbreviated.
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
}

// GitRefs is what a message can refer to in a repository; the newest come first.
type GitRefs struct {
	// Branch is the current one, empty for a detached head.
	Branch string `json:"branch,omitempty"`
	// Base is the default branch, unless it is the current one.
	Base     string      `json:"base,omitempty"`
	Branches []string    `json:"branches"`
	Tags     []string    `json:"tags"`
	Commits  []GitCommit `json:"commits"`
	// Changed counts tracked files with uncommitted changes, Staged those with staged ones.
	Changed int `json:"changed,omitempty"`
	Staged  int `json:"staged,omitempty"`
}

type GitChangeKind string

const (
	GitChangeKindAdded      GitChangeKind = "added"
	GitChangeKindModified   GitChangeKind = "modified"
	GitChangeKindDeleted    GitChangeKind = "deleted"
	GitChangeKindRenamed    GitChangeKind = "renamed"
	GitChangeKindUntracked  GitChangeKind = "untracked"
	GitChangeKindConflicted GitChangeKind = "conflicted"
)

type GitChange struct {
	// Path is relative to the root of the repository.
	Path string `json:"path"`
	// OldPath is set for a renamed file.
	OldPath string        `json:"oldPath,omitempty"`
	Kind    GitChangeKind `json:"kind"`
	Added   int           `json:"added,omitempty"`
	Removed int           `json:"removed,omitempty"`
	Binary  bool          `json:"binary,omitempty"`
	// Repository: it is a submodule or another repository inside this one.
	Repository bool `json:"repository,omitempty"`
}

type GitChangeList struct {
	Changes []GitChange `json:"changes"`
	// Total counts the changes, also those left out of Changes.
	Total int `json:"total"`
}

// GitStatus describes the whole repository, also when the directory is only a part of it.
type GitStatus struct {
	// Repository is false outside of one; nothing else is set then.
	Repository bool   `json:"repository"`
	Root       string `json:"root,omitempty"`
	// Prefix is the directory asked about, relative to the root with a slash at its end; empty for the root.
	Prefix string `json:"prefix,omitempty"`
	// Branch is empty when the head is detached.
	Branch string `json:"branch,omitempty"`
	// Commit is the short id of the head; empty before the first commit.
	Commit   string `json:"commit,omitempty"`
	Upstream string `json:"upstream,omitempty"`
	Ahead    int    `json:"ahead,omitempty"`
	Behind   int    `json:"behind,omitempty"`
	// Base is what the changes are compared with. It is the head when there is no default branch.
	Base GitBase `json:"base,omitempty"`
	// DefaultBranch is what GitBaseBranch compares with; empty when that is not possible.
	DefaultBranch string      `json:"defaultBranch,omitempty"`
	Changes       []GitChange `json:"changes"`
	// Total counts the changes, also those left out of Changes.
	Total int `json:"total"`
	// Staged and Unstaged divide the uncommitted changes; a file can be in both.
	// They are only set when something is staged and Base is the head.
	Staged   *GitChangeList `json:"staged,omitempty"`
	Unstaged *GitChangeList `json:"unstaged,omitempty"`
}

// GitDiffParams names a file as FileParams does. Its repository can be another one than that of Cwd.
type GitDiffParams struct {
	Cwd  string  `json:"cwd"`
	Path string  `json:"path"`
	Base GitBase `json:"base,omitempty"`
	// Part leaves out the other uncommitted changes; it does nothing with GitBaseBranch.
	Part GitPart `json:"part,omitempty"`
}

type GitDiff struct {
	Repository bool `json:"repository"`
	// Patch is a unified diff of git; empty when nothing changed.
	Patch   string `json:"patch,omitempty"`
	OldPath string `json:"oldPath,omitempty"`
	Binary  bool   `json:"binary,omitempty"`
	// Truncated: the end of the patch is missing.
	Truncated bool `json:"truncated,omitempty"`
	// Nested: the path is another repository inside this one that git does not track.
	Nested bool `json:"nested,omitempty"`
	// DefaultBranch is what the file is compared with; empty when that is the head.
	DefaultBranch string `json:"defaultBranch,omitempty"`
}

// Terminals. Their output and input travel in binary frames whose id is that of
// the terminal.attach request.

const (
	// BinaryTerminalOutput is output to show.
	BinaryTerminalOutput = 3
	// BinaryTerminalReset comes before the output of a new attachment, and of one
	// that fell behind what the daemon keeps: the output starts over. The data is a
	// big-endian uint32: how many bytes of it hold only queries that were answered
	// before.
	BinaryTerminalReset = 4
	// BinaryTerminalInput is what the user typed.
	BinaryTerminalInput = 5
	// BinaryTerminalAnswer is what the client's terminal answers to a query of the
	// program. The daemon passes on those of one client.
	BinaryTerminalAnswer = 6
	// BinaryTerminalAck says how many more bytes of output were shown, as a
	// big-endian uint32. Without it the daemon stops after TerminalWindow bytes.
	BinaryTerminalAck = 7
	TerminalWindow    = 256 * 1024
)

type Terminal struct {
	ID string `json:"id"`
	// Cwd is the directory it was opened in.
	Cwd       string `json:"cwd"`
	Title     string `json:"title"`
	CreatedAt int64  `json:"createdAt"`
	// SessionID is the session it was opened for, whose terminal UI is its program.
	SessionID string `json:"sessionId,omitempty"`
	// Cols and Rows are what the client that used it last can show. All others show
	// this size too.
	Cols int `json:"cols"`
	Rows int `json:"rows"`
	// Exit is set once the program ended.
	Exit *TerminalExit `json:"exit,omitempty"`
	// Commit: its program is omp commit, for the repository at Cwd.
	Commit bool `json:"commit,omitempty"`
}

type TerminalExit struct {
	// Code is -1 when a signal ended the program, or it did not start.
	Code   int    `json:"code"`
	Signal string `json:"signal,omitempty"`
	// Error says why it did not start.
	Error string `json:"error,omitempty"`
}

// TerminalList answers terminals.watch, and is the data of the terminals event.
type TerminalList struct {
	Terminals []Terminal `json:"terminals"`
}

// TerminalCreateParams opens a shell in a directory. For git.commit, it runs omp
// commit in the repository the directory belongs to; when that runs already, the
// answer is its Terminal.
type TerminalCreateParams struct {
	Cwd  string `json:"cwd"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

// OpenTerminalParams opens a session in omp's terminal UI; the answer is its Terminal.
type OpenTerminalParams struct {
	SessionID string `json:"sessionId"`
	Cols      int    `json:"cols"`
	Rows      int    `json:"rows"`
}

type TerminalParams struct {
	TerminalID string `json:"terminalId"`
}

type TerminalResizeParams struct {
	TerminalID string `json:"terminalId"`
	Cols       int    `json:"cols"`
	Rows       int    `json:"rows"`
}

type TerminalCloseParams struct {
	TerminalID string `json:"terminalId"`
	// Force also ends a program that runs in the foreground of the shell, and a
	// terminal UI whose agent is working.
	Force bool `json:"force,omitempty"`
}

type TerminalCloseResult struct {
	// Running names the program that kept the terminal from being closed.
	Running string `json:"running,omitempty"`
}
