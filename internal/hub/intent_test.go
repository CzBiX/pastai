package hub

import "testing"

func TestIntents(t *testing.T) {
	var i intents
	expect := func(when, want string) {
		t.Helper()
		if i.text != want {
			t.Fatalf("%s: %q, want %q", when, i.text, want)
		}
	}
	i.set("a", "Reading the parser...")
	expect("streamed call", "Reading the parser")
	i.start("a", "")
	i.start("b", "Running tests")
	expect("two calls", "Running tests")
	i.end("b")
	expect("newest ended", "Reading the parser")
	i.start("c", "")
	expect("call without an intent", "Reading the parser")
	i.end("c")
	i.end("a")
	expect("thinking after the calls", "Reading the parser")
	i.set("", lastTitle("Weighing options\nChecking edge cases\n"))
	expect("thinking title", "Checking edge cases")
	i.set("", lastTitle("\n"))
	expect("empty title", "Checking edge cases")
}

func TestIntentLabel(t *testing.T) {
	for intent, want := range map[string]string{
		"Fixing tests: the parser": "Fixing tests",
		"Opening http://localhost": "Opening http://localhost",
		"Fixing tests:":            "Fixing tests",
		": odd":                    ": odd",
	} {
		if got := intentLabel(intent); got != want {
			t.Errorf("%q: %q, want %q", intent, got, want)
		}
	}
}

func TestStreamedIntent(t *testing.T) {
	for args, want := range map[string]string{
		`{"i":"Say \"hi\"","content":"x`:     `Say "hi"`,
		`{ "i": "Listing", "command": "ls"}`: "Listing",
		`{"i":"List`:                         "",
		`{"i":{"a":1}}`:                      "",
		`{"command":"echo","i":"later"}`:     "",
	} {
		if got := streamedIntent(args); got != want {
			t.Errorf("%s: %q, want %q", args, got, want)
		}
	}
}
