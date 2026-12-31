// Package fakemodel is a scripted OpenAI-compatible chat server, so tests can
// drive a real omp process without a provider.
//
// The reply is chosen by the text of the last user message:
//
//	bash: <command>   call the bash tool
//	write: <path>     call the write tool
//	ask: <html>       call the ask tool with the given form
//	propose: <title>  write local://ship-plan.md, then run propose
//	call: <tool> <json>  call any tool; the arguments stream in small pieces
//	steps: <n>        think and call the bash tool, n times in a row, with an
//	                  intent when omp asks for one
//	slow: <n>         stream n words, 50 ms apart
//	think: <text>     stream the text as reasoning, then answer
//	markdown          stream a sample of every markdown element
//	inject: <text>    answer with an <inject> block, as /btw does for a request
//	fail              answer with HTTP 400
//	limit: <n>        answer with HTTP 429, quota used up, for n seconds, then
//	                  like anything else
//	busy: <n>         the same, but with an overload as the error of the stream
//	(prediction)      omp's request for the user's next message: Predictions
//	anything else     "echo: <text>"
//
// After a tool result it answers "tool said: <result>".
package fakemodel

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type message struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type request struct {
	Messages []message         `json:"messages"`
	Tools    []json.RawMessage `json:"tools"`
	Stream   bool              `json:"stream"`
}

// wantsIntent tells whether omp asks to name the intent of a bash call.
func (r request) wantsIntent() bool {
	for _, raw := range r.Tools {
		var tool struct {
			Function struct {
				Name       string `json:"name"`
				Parameters struct {
					Properties map[string]json.RawMessage `json:"properties"`
				} `json:"parameters"`
			} `json:"function"`
		}
		if json.Unmarshal(raw, &tool) == nil && tool.Function.Name == "bash" {
			_, ok := tool.Function.Parameters.Properties["i"]
			return ok
		}
	}
	return false
}

func (m message) text() string {
	var s string
	if json.Unmarshal(m.Content, &s) == nil {
		return s
	}
	var parts []struct {
		Text string `json:"text"`
	}
	_ = json.Unmarshal(m.Content, &parts)
	var out []string
	for _, p := range parts {
		if p.Text != "" {
			out = append(out, p.Text)
		}
	}
	return strings.Join(out, "\n")
}

// Predictions are what the server expects the user to send next: all of them
// when omp asks for alternatives, else the first.
var Predictions = []string{"run the tests", "run the linter", "commit this"}

// Title is what the server answers to requests that offer no tools (omp's
// title generation).
const Title = "Fake generated title"

// Handler serves /v1/chat/completions. It logs requests when FAKEMODEL_LOG is set.
func Handler() http.Handler {
	log := slog.New(slog.DiscardHandler)
	if os.Getenv("FAKEMODEL_LOG") != "" {
		log = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}
	var blocks blocks
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", func(w http.ResponseWriter, r *http.Request) { serve(w, r, log, &blocks) })
	return mux
}

// blocks holds when each prompt that fails for some time stops failing.
type blocks struct {
	mu    sync.Mutex
	until map[string]time.Time
}

// left returns how long a prompt goes on to fail; the first call starts the time.
func (b *blocks) left(text, seconds string) time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	until, ok := b.until[text]
	if !ok {
		n, _ := strconv.Atoi(seconds)
		until = time.Now().Add(time.Duration(n) * time.Second)
		if b.until == nil {
			b.until = map[string]time.Time{}
		}
		b.until[text] = until
	}
	left := time.Until(until)
	if left <= 0 {
		// The same prompt fails again.
		delete(b.until, text)
	}
	return left
}

func serve(w http.ResponseWriter, r *http.Request, log *slog.Logger, blocks *blocks) {
	var req request
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	last := message{}
	steps, done := 0, 0
	for _, m := range req.Messages {
		switch m.Role {
		case "user":
			last = m
			count, _ := strings.CutPrefix(prompt(m), "steps: ")
			steps, _ = strconv.Atoi(count)
			done = 0
		case "tool":
			last = m
			done++
		}
	}
	text := prompt(last)
	log.Info("fakemodel request", "role", last.Role, "tools", len(req.Tools), "stream", req.Stream, "text", fmt.Sprintf("%.300s", text))
	s := &stream{w: w, on: req.Stream}
	switch {
	case strings.Contains(last.text(), "<composer-prediction>"):
		if strings.Contains(last.text(), "one per line") {
			s.text(strings.Join(Predictions, "\n"))
		} else {
			s.text(Predictions[0])
		}
	case len(req.Tools) == 0:
		s.text(Title)
	case done < steps:
		if !pieces(r, fmt.Sprintf("Now comes step %d of %d.", done+1, steps), 6, 150*time.Millisecond, s.reasoning) {
			return
		}
		args := map[string]any{"command": fmt.Sprintf("sleep 1; seq %d", 10*(done+1))}
		if req.wantsIntent() {
			args["i"] = fmt.Sprintf("Counting to %d", 10*(done+1))
		}
		s.tool("bash", args)
	case last.Role == "tool" && strings.Contains(text, "ship-plan.md") && !strings.Contains(text, "pprove"):
		// propose is a command of the bash tool.
		s.tool("bash", map[string]any{"command": "propose ship"})
	case last.Role == "tool":
		s.text("tool said: " + clip(text, 200))
	case strings.HasPrefix(text, "bash: "):
		s.tool("bash", map[string]any{"command": strings.TrimPrefix(text, "bash: ")})
	case strings.HasPrefix(text, "write: "):
		s.tool("write", map[string]any{"path": strings.TrimPrefix(text, "write: "), "content": "hello\n"})
	case strings.HasPrefix(text, "propose: "):
		s.tool("write", map[string]any{"path": "local://ship-plan.md", "content": "# " + strings.TrimPrefix(text, "propose: ") + "\n\n1. Do it\n"})
	case strings.HasPrefix(text, "ask: "):
		s.tool("ask", map[string]any{"html": strings.TrimPrefix(text, "ask: ")})
	case strings.HasPrefix(text, "call: "):
		name, args, _ := strings.Cut(strings.TrimPrefix(text, "call: "), " ")
		if !json.Valid([]byte(args)) {
			http.Error(w, `{"error":{"message":"call: arguments are not JSON"}}`, http.StatusBadRequest)
			return
		}
		s.toolCall(name, args)
		if s.on && !pieces(r, args, 12, 20*time.Millisecond, s.arguments) {
			return
		}
	case strings.HasPrefix(text, "slow: "):
		n, _ := strconv.Atoi(strings.TrimPrefix(text, "slow: "))
		for i := range n {
			s.text(fmt.Sprintf("word%d ", i))
			if !pause(r, 50*time.Millisecond) {
				return
			}
		}
	case strings.HasPrefix(text, "think: "):
		if !pieces(r, strings.TrimPrefix(text, "think: "), 6, 30*time.Millisecond, s.reasoning) {
			return
		}
		s.text("thought about it")
	case text == "markdown":
		if !pieces(r, sample, 8, 15*time.Millisecond, s.text) {
			return
		}
	case strings.HasPrefix(text, "inject: "):
		if !pieces(r, "Noted.\n<inject>"+strings.TrimPrefix(text, "inject: ")+"</inject>", 6, 30*time.Millisecond, s.text) {
			return
		}
	case text == "fail":
		http.Error(w, `{"error":{"message":"scripted failure"}}`, http.StatusBadRequest)
		return
	case strings.HasPrefix(text, "limit: "), strings.HasPrefix(text, "busy: "):
		kind, seconds, _ := strings.Cut(text, ": ")
		if left := blocks.left(text, seconds); left > 0 {
			if kind == "busy" {
				// omp repeats a request that got an HTTP error without telling.
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = fmt.Fprint(w, "data: {\"error\":{\"message\":\"scripted: the server is overloaded\",\"type\":\"overloaded_error\"}}\n\n")
				return
			}
			w.Header().Set("Retry-After-Ms", strconv.FormatInt(left.Milliseconds()+1, 10))
			http.Error(w, `{"error":{"message":"The usage limit has been reached","type":"usage_limit_reached"}}`, http.StatusTooManyRequests)
			return
		}
		s.text("echo: " + text)
	default:
		s.text("echo: " + text)
	}
	s.finish()
}

// prompt is the text of a message without the reminder block that omp puts
// before the first user message.
func prompt(m message) string {
	text := m.text()
	if _, btw, ok := strings.Cut(text, "<btw>\n"); ok {
		_, question, _ := strings.Cut(btw, "\nQuestion:\n")
		question, _, _ = strings.Cut(question, "\n</btw>")
		return strings.TrimSpace(question)
	}
	if i := strings.LastIndex(text, "</system-reminder>"); i >= 0 {
		text = text[i+len("</system-reminder>"):]
	}
	// Agents of the task tool take the same prompts.
	text = strings.TrimPrefix(strings.TrimSpace(text), "Complete assignment thoroughly:")
	return strings.TrimSpace(text)
}

// pause reports false when the client is gone.
func pause(r *http.Request, d time.Duration) bool {
	select {
	case <-time.After(d):
		return true
	case <-r.Context().Done():
		return false
	}
}

// pieces sends text n runes at a time.
func pieces(r *http.Request, text string, n int, every time.Duration, send func(string)) bool {
	for runes := []rune(text); len(runes) > 0; {
		n = min(n, len(runes))
		send(string(runes[:n]))
		runes = runes[n:]
		if !pause(r, every) {
			return false
		}
	}
	return true
}

func clip(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

type stream struct {
	w      http.ResponseWriter
	on     bool
	opened bool
	all    strings.Builder
	calls  []any
}

func (s *stream) send(delta map[string]any, finish any) {
	if !s.on {
		return
	}
	if !s.opened {
		s.opened = true
		s.w.Header().Set("Content-Type", "text/event-stream")
	}
	data, _ := json.Marshal(map[string]any{
		"id": "fake", "object": "chat.completion.chunk", "model": "fake",
		"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
	})
	fmt.Fprintf(s.w, "data: %s\n\n", data)
	_ = http.NewResponseController(s.w).Flush()
}

func (s *stream) text(t string) {
	s.all.WriteString(t)
	s.send(map[string]any{"role": "assistant", "content": t}, nil)
}

func (s *stream) reasoning(t string) {
	s.send(map[string]any{"role": "assistant", "reasoning_content": t}, nil)
}

func (s *stream) tool(name string, args map[string]any) {
	data, _ := json.Marshal(args)
	s.toolCall(name, string(data))
	s.arguments(string(data))
}

// toolCall starts a call; when streaming, its arguments follow.
func (s *stream) toolCall(name, args string) {
	call := func(args string) map[string]any {
		return map[string]any{
			"index": 0, "id": fmt.Sprintf("call_%d", time.Now().UnixNano()), "type": "function",
			"function": map[string]any{"name": name, "arguments": args},
		}
	}
	s.calls = append(s.calls, call(args))
	s.send(map[string]any{"role": "assistant", "tool_calls": []any{call("")}}, nil)
}

func (s *stream) arguments(part string) {
	s.send(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "function": map[string]any{"arguments": part}}}}, nil)
}

func (s *stream) finish() {
	reason := "stop"
	if len(s.calls) > 0 {
		reason = "tool_calls"
	}
	usage := map[string]any{"prompt_tokens": 1000, "completion_tokens": 20, "total_tokens": 1020,
		"prompt_tokens_details": map[string]any{"cached_tokens": 800}}
	if s.on {
		s.send(map[string]any{}, reason)
		data, _ := json.Marshal(map[string]any{"id": "fake", "object": "chat.completion.chunk", "model": "fake", "choices": []any{}, "usage": usage})
		fmt.Fprintf(s.w, "data: %s\n\ndata: [DONE]\n\n", data)
		return
	}
	msg := map[string]any{"role": "assistant", "content": s.all.String()}
	if len(s.calls) > 0 {
		msg["tool_calls"] = s.calls
	}
	s.w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(s.w).Encode(map[string]any{
		"id": "fake", "object": "chat.completion", "model": "fake", "usage": usage,
		"choices": []any{map[string]any{"index": 0, "message": msg, "finish_reason": reason}},
	})
}

const sample = `# Heading one

A paragraph with **bold**, *italic*, ~~struck~~, ` + "`inline code`" + ` and a [link](https://example.com).
A second line, and a path: [plan](docs/plan.md).

## Lists

1. First
2. Second
   - nested ` + "`item`" + `
   - another

- [x] done
- [ ] open

> A quote with
> two lines.

### Code

` + "```go" + `
func main() {
	fmt.Println("a line that is long enough to need scrolling on a phone, and then some more of it", 42)
}
` + "```" + `

| Tool | Purpose | Notes |
|:-----|:-------:|------:|
| bash | runs commands | the output is cut when long |
| read | reads files, folders and URLs | ` + "`path:10-20`" + ` |
| edit | changes files | shows a diff |

---

中文段落：列表、表格和代码块都应当清楚易读。
`

// WriteAgentDir creates an omp agent directory whose only provider is the
// server at baseURL. extraConfig is appended to config.yml.
func WriteAgentDir(dir, baseURL, extraConfig string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	model := func(id string) string {
		return "    - id: " + id + "\n      name: " + id + "\n      input: [text, image]\n      contextWindow: 100000\n      maxTokens: 4096\n" +
			"      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }\n"
	}
	models := "providers:\n  fake:\n    baseUrl: " + baseURL + "/v1\n    apiKey: fake\n    api: openai-completions\n    models:\n" + model("one") + model("two")
	// Its terminal UI would begin with a tour otherwise.
	config := "setupVersion: 1000\nmodelRoles:\n  default: fake/one\n  smol: fake/one\n  tiny: fake/one\n" + extraConfig
	if err := os.WriteFile(filepath.Join(dir, "models.yml"), []byte(models), 0o600); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "config.yml"), []byte(config), 0o600)
}
