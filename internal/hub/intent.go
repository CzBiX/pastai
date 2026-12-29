package hub

import (
	"encoding/json"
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
