package omp

import (
	"slices"

	"pastai/internal/protocol"
)

// reply is how long one answer of the model took.
type reply struct {
	endedAt int64
	// durationMs and ttftMs are 0 when omp did not record them.
	durationMs, ttftMs float64
}

// turn sums up the agent's turn up to an entry. It is never changed: the entries
// that follow on several branches share it.
type turn struct {
	startedAt int64
	steps     int
	modelMs   float64
	// Averages only take the replies whose times were recorded.
	ttftMs      float64
	ttfts       int
	generated   int64
	generatedMs float64
	usage       protocol.Usage
	prompt      promptCache
}

// minGeneratedMs: faster replies came from a cache or at once, so their speed
// means nothing; as in omp.
const minGeneratedMs = 100

// promptCache counts the prompt tokens of the agent's own requests.
type promptCache struct{ cached, prompted int64 }

func (c *promptCache) add(u *rawUsage) {
	c.cached += u.CacheRead
	c.prompted += u.Input + u.CacheRead + u.CacheWrite
}

func (c promptCache) hit() float64 {
	if c.prompted == 0 {
		return 0
	}
	return float64(c.cached) / float64(c.prompted)
}

func addUsage(sum *protocol.Usage, u *rawUsage) {
	sum.Input += u.Input
	sum.Output += u.Output
	sum.CacheRead += u.CacheRead
	sum.CacheWrite += u.CacheWrite
	sum.Cost += u.Cost.Total
}

// StartsTurn reports whether the agent begins a turn with this item.
func StartsTurn(item *protocol.Item) bool {
	return item.Kind == protocol.ItemKindUser || item.Kind == protocol.ItemKindContinue
}

// TurnStart is when the last turn of the branch began, 0 without one.
func (t *Transcript) TurnStart() int64 {
	for _, item := range slices.Backward(t.items) {
		if item.Turn != nil {
			return item.Turn.StartedAt
		}
	}
	return 0
}

// takeTurn sets the turn of an entry from that of its parent, and shows it on
// the item. The web app splits turns at the same kinds.
func (e *entry) takeTurn(before *turn) {
	e.turn = before
	if e.item == nil {
		return
	}
	switch e.item.Kind {
	case protocol.ItemKindUser, protocol.ItemKindContinue:
		// A queued message is recorded when the agent gets to it, long after it was written.
		e.turn = &turn{startedAt: e.recordedAt}
		e.item.Turn = &protocol.Turn{StartedAt: e.recordedAt, EndedAt: e.recordedAt}
	case protocol.ItemKindShell, protocol.ItemKindClear:
		e.turn = nil
	case protocol.ItemKindToolResult:
		// A subagent; the next reply shows what it spent.
		if e.usage != nil && before != nil {
			next := *before
			addUsage(&next.usage, e.usage)
			e.turn = &next
		}
	case protocol.ItemKindAssistant:
		// Without a message before it, the agent began by itself.
		next := turn{startedAt: e.item.Time}
		if before != nil {
			next = *before
		}
		next.reply(e)
		e.turn = &next
		e.item.Turn = next.show(e.reply.endedAt)
	}
}

func (t *turn) reply(e *entry) {
	t.steps++
	r := e.reply
	if r.durationMs > 0 {
		t.modelMs += r.durationMs
	} else {
		// Stopped replies have no duration.
		t.modelMs += float64(max(0, r.endedAt-e.item.Time))
	}
	if r.ttftMs > 0 {
		t.ttftMs += r.ttftMs
		t.ttfts++
	}
	if u := e.usage; u != nil {
		addUsage(&t.usage, u)
		t.prompt.add(u)
		if u.Output > 0 && r.durationMs >= minGeneratedMs {
			t.generated += u.Output
			t.generatedMs += r.durationMs
		}
	}
}

func (t *turn) show(endedAt int64) *protocol.Turn {
	shown := &protocol.Turn{StartedAt: t.startedAt, EndedAt: max(t.startedAt, endedAt), Steps: t.steps, ModelMs: int64(t.modelMs)}
	if t.ttfts > 0 {
		shown.TtftMs = int64(t.ttftMs / float64(t.ttfts))
	}
	if t.generatedMs > 0 {
		shown.Rate = float64(t.generated) / t.generatedMs * 1000
	}
	if t.usage != (protocol.Usage{}) {
		usage := t.usage
		usage.CacheHit = t.prompt.hit()
		shown.Usage = &usage
	}
	return shown
}
