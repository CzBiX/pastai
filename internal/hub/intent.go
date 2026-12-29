package hub

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// intents tracks the line that says what the agent is doing, by the rules of
// omp's terminal UI (event-controller.ts), as RPC mode leaves it out: the intent
// of the newest running tool call, or the newest thinking title. It stays while
// the model thinks about what to do next.
type intents struct {
	text string
	// call is the tool call text is from; empty for a thinking title.
	call string
	// running are the calls being executed, oldest first.
	running []runningIntent
	// waiting names what the run waits for, in place of text.
	waiting string
	// async: the run is paused until outside work resumes it.
	async bool
}

// line is what to show.
func (i *intents) line() string {
	if i.waiting != "" {
		return i.waiting
	}
	return i.text
}

// wakes is what can resume a paused run, as the extension reports it.
type wakes struct {
	Jobs   []string `json:"jobs"`
	Agents []string `json:"agents"`
	Error  string   `json:"error"`
}

// waitLine names what a paused run waits for. sources is nil when unknown.
func waitLine(sources *wakes) string {
	if sources == nil {
		return "Waiting for background work"
	}
	var parts []string
	for _, part := range []string{namedIDs(sources.Jobs, "background job"), namedIDs(sources.Agents, "agent")} {
		if part != "" {
			parts = append(parts, part)
		}
	}
	if len(parts) == 0 {
		// Only results or messages on their way can keep the run open now.
		return "Delivering queued results"
	}
	return "Waiting for " + strings.Join(parts, "; ")
}

func advisorLine(advisors []string) string {
	if len(advisors) == 0 {
		return "Waiting for advisor review"
	}
	return "Waiting for review by " + namedIDs(advisors, "advisor")
}

// namedIDs lists the first ids: "2 agents: A, B".
func namedIDs(ids []string, noun string) string {
	const listed = 3
	switch {
	case len(ids) == 0:
		return ""
	case len(ids) == 1:
		return noun + " " + ids[0]
	case len(ids) > listed:
		return fmt.Sprintf("%d %ss: %s +%d", len(ids), noun, strings.Join(ids[:listed], ", "), len(ids)-listed)
	}
	return fmt.Sprintf("%d %ss: %s", len(ids), noun, strings.Join(ids, ", "))
}

type runningIntent struct{ call, text string }

// set shows the intent of a call, or a thinking title when call is empty.
func (i *intents) set(call, text string) {
	if call != "" {
		text = intentLabel(text)
	}
	if text = intentLine(text); text != "" {
		i.call, i.text = call, text
	}
}

// start notes that a call is executed. An intent that was streamed counts when
// omp repeats none.
func (i *intents) start(call, text string) {
	text = intentLine(intentLabel(text))
	if text == "" && i.call == call {
		text = i.text
	}
	if text == "" {
		return
	}
	i.call, i.text = call, text
	i.running = append(i.running, runningIntent{call, text})
}

// end hands over to the newest call still running; without one the text stays.
func (i *intents) end(call string) {
	i.running = slices.DeleteFunc(i.running, func(r runningIntent) bool { return r.call == call })
	if i.call == call && len(i.running) > 0 {
		last := i.running[len(i.running)-1]
		i.call, i.text = last.call, last.text
	}
}

var intentDetails = regexp.MustCompile(`:(\s|$)`)

// intentLabel cuts the details off a tool intent: "Fixing tests: the parser".
func intentLabel(intent string) string {
	if at := intentDetails.FindStringIndex(intent); at != nil {
		if label := strings.TrimSpace(intent[:at[0]]); label != "" {
			return label
		}
	}
	return intent
}

func intentLine(text string) string {
	return strings.TrimSpace(strings.TrimRight(strings.TrimSpace(text), "."))
}

// lastTitle is the newest of the titles a model writes in place of its thoughts,
// one per line.
func lastTitle(titles string) string {
	titles = strings.TrimSpace(titles)
	return titles[strings.LastIndexByte(titles, '\n')+1:]
}

// The intent is the first argument, so it is known long before a large call ends.
var intentArgument = regexp.MustCompile(`^\s*\{\s*"i"\s*:\s*("(?:[^"\\]|\\.)*")`)

// streamedIntent reads the intent from the start of a call's arguments.
func streamedIntent(args string) string {
	match := intentArgument.FindStringSubmatch(args)
	if match == nil {
		return ""
	}
	var intent string
	_ = json.Unmarshal([]byte(match[1]), &intent)
	return intent
}
