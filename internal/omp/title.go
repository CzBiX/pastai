package omp

import (
	"slices"
	"strings"
)

// TitleState is what the title of omp's terminal UI says about its agent.
type TitleState int

const (
	// TitleUnknown: omp was told not to show it, or an extension sets the title.
	TitleUnknown TitleState = iota
	TitleIdle
	TitleWorking
	// TitleAttention: the agent waits for the user.
	TitleAttention
)

// ParseTitle reads the title of omp's terminal UI: "π > name" while it is idle,
// "π ! name" while it asks something, and "π ⠙ name" with changing signs while it
// works, all perhaps after a prefix of the user (title-generator.ts).
func ParseTitle(title string) TitleState {
	if title == "" {
		// Still starting.
		return TitleIdle
	}
	words := strings.Fields(title)
	at := slices.Index(words, "π")
	if at < 0 || at+1 == len(words) {
		return TitleUnknown
	}
	switch sign := words[at+1]; {
	case sign == ">":
		return TitleIdle
	case sign == "!":
		return TitleAttention
	case len([]rune(sign)) == 1:
		return TitleWorking
	}
	return TitleUnknown
}
