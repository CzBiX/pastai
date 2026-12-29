package terminal

import (
	"bytes"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// phase is where in a control sequence an output is.
type phase int

const (
	ground phase = iota
	escape
	// csi collects parameters until the final byte.
	csi
	// osc collects a text that BEL or ESC \ ends; device is a string of another
	// kind, which only ESC \ ends.
	osc
	device
)

const (
	esc = 0x1b
	bel = 0x07
	can = 0x18
	sub = 0x1a

	// maxCollected bounds what is remembered of one sequence.
	maxCollected = 512
	maxKitty     = 16
)

// tracker follows an output and knows the state a terminal is in after it, as far
// as programs set it once and rely on it. Its fields are saved for the next daemon.
type tracker struct {
	Phase     phase  `json:"phase,omitempty"`
	Collected []byte `json:"collected,omitempty"`
	// Modes are the private modes that differ from their default, in the order they
	// were set.
	Modes  []mode `json:"modes,omitempty"`
	Keypad bool   `json:"keypad,omitempty"`
	// Kitty are the keyboard flags pushed on the normal and the alternate screen.
	Kitty [2][]int `json:"kitty"`

	// title gets the titles programs set.
	title func(string)
}

type mode struct {
	Number int  `json:"number"`
	On     bool `json:"on"`
}

// restored are the private modes to bring back, by number. Of one group the last
// counts, and resetting any resets all.
var restored = map[int]struct {
	group int
	// on is the default.
	on bool
}{
	1:    {group: 1},
	6:    {group: 6},
	7:    {group: 7, on: true},
	9:    {group: mouse},
	25:   {group: 25, on: true},
	45:   {group: 45},
	47:   {group: alternate},
	66:   {group: 66},
	1000: {group: mouse},
	1002: {group: mouse},
	1003: {group: mouse},
	1004: {group: 1004},
	1005: {group: mouseEncoding},
	1006: {group: mouseEncoding},
	1015: {group: mouseEncoding},
	1016: {group: mouseEncoding},
	1047: {group: alternate},
	1049: {group: alternate},
	2004: {group: 2004},
}

const (
	mouse         = 1000
	mouseEncoding = 1006
	alternate     = 1049
)

func (t *tracker) clone() tracker {
	c := *t
	c.Collected, c.Modes = slices.Clone(t.Collected), slices.Clone(t.Modes)
	c.Kitty = [2][]int{slices.Clone(t.Kitty[0]), slices.Clone(t.Kitty[1])}
	c.title = nil
	return c
}

func (t *tracker) feed(p []byte) {
	for len(p) > 0 {
		switch t.Phase {
		case ground:
			i := bytes.IndexByte(p, esc)
			if i < 0 {
				return
			}
			t.begin(escape)
			p = p[i+1:]
		case osc, device:
			i := bytes.IndexAny(p, "\x1b\x07\x18\x1a")
			if i < 0 {
				t.collect(p)
				return
			}
			t.collect(p[:i])
			t.endText(p[i])
			p = p[i+1:]
		default:
			t.step(p[0])
			p = p[1:]
		}
	}
}

func (t *tracker) begin(next phase) {
	t.Phase, t.Collected = next, t.Collected[:0]
}

func (t *tracker) collect(p []byte) {
	if t.Phase != device {
		t.Collected = append(t.Collected, p[:min(len(p), maxCollected-len(t.Collected))]...)
	}
}

// endText handles a byte that can end a string.
func (t *tracker) endText(b byte) {
	switch {
	case b == can || b == sub:
		t.begin(ground)
	case b == bel && t.Phase == device:
	default:
		if t.Phase == osc {
			t.command(string(t.Collected))
		}
		if b == esc {
			t.begin(escape)
		} else {
			t.begin(ground)
		}
	}
}

// step handles a byte of an escape or control sequence.
func (t *tracker) step(b byte) {
	switch {
	case b == esc:
		t.begin(escape)
	case b == can || b == sub:
		t.begin(ground)
	case b < 0x20 || b >= 0x7f:
		// Carried out in the middle of the sequence, or ignored.
	case t.Phase == csi:
		if b < 0x40 {
			t.collect([]byte{b})
			return
		}
		t.control(string(t.Collected), b)
		t.begin(ground)
	case b < 0x30:
		t.collect([]byte{b})
	case len(t.Collected) > 0:
		// Selects a character set, for example.
		t.begin(ground)
	default:
		next := ground
		switch b {
		case '[':
			next = csi
		case ']':
			next = osc
		case 'P', 'X', '^', '_':
			next = device
		case 'c':
			*t = tracker{title: t.title}
		case '=':
			t.Keypad = true
		case '>':
			t.Keypad = false
		}
		t.begin(next)
	}
}

// command handles an operating system command.
func (t *tracker) command(text string) {
	kind, title, ok := strings.Cut(text, ";")
	if !ok || kind != "0" && kind != "2" || t.title == nil {
		return
	}
	title = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(title, ""))
	t.title(strings.TrimSpace(title))
}

// control handles a control sequence.
func (t *tracker) control(parameters string, final byte) {
	switch {
	case parameters == "!" && final == 'p':
		// A soft reset leaves the screen and the mouse alone.
		t.Modes = slices.DeleteFunc(t.Modes, func(m mode) bool {
			group := restored[m.Number].group
			return group != alternate && group != mouse && group != mouseEncoding
		})
		t.Keypad = false
	case final == 'h' || final == 'l':
		numbers, ok := strings.CutPrefix(parameters, "?")
		if !ok {
			return
		}
		for text := range strings.SplitSeq(numbers, ";") {
			if number, err := strconv.Atoi(text); err == nil {
				t.set(mode{Number: number, On: final == 'h'})
			}
		}
	case final == 'u' && parameters != "":
		t.keyboard(parameters[0], parameters[1:])
	}
}

func (t *tracker) set(m mode) {
	known, ok := restored[m.Number]
	if !ok {
		return
	}
	t.Modes = slices.DeleteFunc(t.Modes, func(other mode) bool { return restored[other.Number].group == known.group })
	if m.On != known.on {
		t.Modes = append(t.Modes, m)
	}
}

func (t *tracker) onAlternate() bool {
	return slices.ContainsFunc(t.Modes, func(m mode) bool { return restored[m.Number].group == alternate })
}

// keyboard follows the flags of the kitty keyboard protocol.
func (t *tracker) keyboard(action byte, parameters string) {
	flags := &t.Kitty[0]
	if t.onAlternate() {
		flags = &t.Kitty[1]
	}
	first, second, _ := strings.Cut(parameters, ";")
	value, _ := strconv.Atoi(first)
	switch action {
	case '>':
		if *flags = append(*flags, value); len(*flags) > maxKitty {
			*flags = slices.Delete(*flags, 0, 1)
		}
	case '<':
		*flags = (*flags)[:max(0, len(*flags)-max(1, value))]
	case '=':
		if len(*flags) == 0 {
			*flags = append(*flags, 0)
		}
		top := &(*flags)[len(*flags)-1]
		switch second {
		case "2":
			*top |= value
		case "3":
			*top &^= value
		default:
			*top = value
		}
	}
}

// restore returns what brings a terminal of any state into this one.
func (t *tracker) restore() []byte {
	out := []byte("\x1bc")
	push := func(flags []int) {
		for _, value := range flags {
			out = append(strconv.AppendInt(append(out, "\x1b[>"...), int64(value), 10), 'u')
		}
	}
	push(t.Kitty[0])
	for _, m := range t.Modes {
		final := byte('l')
		if m.On {
			final = 'h'
		}
		out = append(strconv.AppendInt(append(out, "\x1b[?"...), int64(m.Number), 10), final)
	}
	if t.onAlternate() {
		push(t.Kitty[1])
	}
	if t.Keypad {
		out = append(out, "\x1b="...)
	}
	return out
}
