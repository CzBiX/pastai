package files

import (
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"pastai/internal/protocol"
)

func TestMention(t *testing.T) {
	f, root := newFiles(t)
	dir := filepath.Join(root, "project")
	home := filepath.Join(root, "home")
	t.Setenv("HOME", home)
	put(t, filepath.Join(home, "notes/a.md"), "")
	put(t, filepath.Join(dir, ".gitignore"), "secret.env\n")
	for _, path := range []string{"src/ui/button.ts", "src/server/button.go", "docs/button guide.md", "secret.env"} {
		put(t, filepath.Join(dir, path), "")
	}
	git := func(args ...string) {
		t.Helper()
		args = append([]string{"-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com"}, args...)
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
	}
	git("init", "-q")
	git("add", ".")
	git("commit", "-qm", "first")
	put(t, filepath.Join(dir, "src/ui/button.ts"), "changed")
	f.forget()

	for query, want := range map[string][]string{
		"":              {"src/ui/button.ts*", "docs/", "src/", ".gitignore", "secret.env"},
		"src/":          {"src/server/", "src/ui/"},
		"./src/":        {"./src/server/", "./src/ui/"},
		"src/ui/":       {"src/ui/button.ts*"},
		"button":        {"src/ui/button.ts*", "docs/button guide.md", "src/server/button.go"},
		"src/button":    {"src/ui/button.ts*", "src/server/button.go"},
		"./button.g":    {"./src/server/button.go"},
		"server":        {"src/server/", "src/server/button.go"},
		"button guide":  {"docs/button guide.md"},
		"SECRET":        {"secret.env"},
		"nothing":       {},
		"nowhere/x":     {},
		"~":             {"~/notes/"},
		"~/notes/A":     {"~/notes/a.md"},
		"..":            {"../home/", "../project/"},
		"../ho":         {"../home/"},
		"../gone/":      {},
		home + "/notes": {home + "/notes/"},
	} {
		result, err := f.Mention(t.Context(), protocol.FileSearchParams{Cwd: dir, Query: query})
		got := []string{}
		for _, entry := range result.Entries {
			path := entry.Path
			if entry.Directory {
				path += "/"
			}
			if entry.Changed {
				path += "*"
			}
			got = append(got, path)
		}
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("%q: %q, %v; want %q", query, got, err, want)
		}
	}
}
