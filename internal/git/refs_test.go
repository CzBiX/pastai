package git

import (
	"reflect"
	"slices"
	"testing"

	"pastai/internal/protocol"
)

func TestRefs(t *testing.T) {
	f := newFixture(t)
	refs := func() protocol.GitRefs {
		t.Helper()
		refs, err := f.git.Refs(t.Context(), protocol.GitRefsParams{Cwd: f.dir})
		if err != nil {
			t.Fatal(err)
		}
		return refs
	}
	if r := refs(); r.Branch != "main" || len(r.Branches)+len(r.Commits) != 0 {
		t.Errorf("without commits: %+v", r)
	}
	f.write("dir/a", "1\n")
	f.write("b", "1\n")
	f.commit("first one")
	f.run("tag", "v1")
	f.run("checkout", "-qb", "topic/x")
	f.write("dir/a", "2\n")
	f.run("add", ".")
	f.write("b", "2\n")
	f.write("dir/new file", "")

	got := refs()
	if len(got.Commits) != 1 || got.Commits[0].Subject != "first one" || len(got.Commits[0].Hash) < 7 {
		t.Errorf("commits: %+v", got.Commits)
	}
	got.Commits = nil
	slices.Sort(got.Branches)
	want := protocol.GitRefs{
		Branch: "topic/x", Base: "main", Branches: []string{"main", "topic/x"}, Tags: []string{"v1"}, Changed: 2, Staged: 1,
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%+v; want %+v", got, want)
	}
	changed, err := f.git.Changed(t.Context(), f.dir+"/dir")
	if err != nil || !slices.Equal(changed, []string{"a", "new file"}) {
		t.Errorf("changed: %q, %v", changed, err)
	}
	if changed, err := f.git.Changed(t.Context(), t.TempDir()); err != nil || changed != nil {
		t.Errorf("outside of a repository: %q, %v", changed, err)
	}
}
