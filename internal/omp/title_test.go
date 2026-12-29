package omp

import "testing"

func TestParseTitle(t *testing.T) {
	for title, want := range map[string]TitleState{
		"":                    TitleIdle,
		"π > project":         TitleIdle,
		"π >":                 TitleIdle,
		"🔵 work π > project":  TitleIdle,
		"π ⠙ 🐛 BUG: fix it":   TitleWorking,
		"π : project":         TitleWorking,
		"π | project":         TitleWorking,
		"π ! π > the project": TitleAttention,
		"π: project":          TitleUnknown,
		"vim main.go":         TitleUnknown,
	} {
		if got := ParseTitle(title); got != want {
			t.Errorf("%q: %d, want %d", title, got, want)
		}
	}
}
