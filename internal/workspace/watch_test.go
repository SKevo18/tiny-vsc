package workspace

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestGitChanges(t *testing.T) {
	for _, tc := range []struct {
		path     string
		relevant bool
	}{
		{"refs/heads/main", true}, {"HEAD", true}, {"index", true}, {"FETCH_HEAD", true},
		{"index.lock", false}, {"objects/ab/cdef", false}, {"logs/HEAD", false},
	} {
		var b batch
		b.add(change{filepath.FromSlash("/repo/.git/" + tc.path), "modify"}, true)
		if b.git != tc.relevant || len(b.changes) > 0 {
			t.Errorf("%q produced %+v", tc.path, b)
		}
	}
}

func TestWatchedPathsAndOverflow(t *testing.T) {
	var got []string
	s := New(func(_ string, data any) { got = data.(map[string][]string)["paths"] })
	s.files["/real/notes.txt"] = &watchedFile{real: "/real/notes.txt", refs: 1}
	s.files["/link/notes.txt"] = &watchedFile{real: "/real/notes.txt", refs: 1}
	s.files["/real/other.txt"] = &watchedFile{real: "/real/other.txt", refs: 1}
	var b batch
	b.add(change{"/real/notes.txt", "modify"}, false)
	s.fileChanged(b)
	if !slices.Equal(got, []string{"/link/notes.txt", "/real/notes.txt"}) {
		t.Fatalf("aliases = %q", got)
	}
	b.add(change{}, false)
	s.fileChanged(b)
	if !slices.Equal(got, []string{"/link/notes.txt", "/real/notes.txt", "/real/other.txt"}) {
		t.Fatalf("rescan = %q", got)
	}
}

func TestModifyPreservesRename(t *testing.T) {
	var b batch
	b.add(change{"/repo/notes.txt", "rename"}, true)
	b.add(change{"/repo/notes.txt", "modify"}, true)
	if len(b.changes) != 1 || b.changes[0].Kind != "rename" {
		t.Fatalf("changes = %+v", b.changes)
	}
}

func params(t *testing.T, data any) json.RawMessage {
	t.Helper()
	p, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestWatchMissingFileAndUpdateIndex(t *testing.T) {
	root, err := canonical(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ready := make(chan int, 8)
	changed := make(chan []string, 8)
	s := New(func(topic string, payload any) {
		switch topic {
		case "index.ready":
			ready <- payload.(map[string]any)["count"].(int)
		case "fs.fileChanged":
			changed <- payload.(map[string][]string)["paths"]
		}
	})
	t.Cleanup(s.Close)
	req := params(t, map[string]string{"root": root})
	if _, err := s.Workspace(t.Context(), "open", req); err != nil {
		t.Fatal(err)
	}
	deadline := time.After(5 * time.Second)
	select {
	case n := <-ready:
		if n != 0 {
			t.Fatalf("unexpected initial count %d", n)
		}
	case <-deadline:
		t.Fatal("initial index never became ready")
	}
	path := filepath.Join(root, "new.txt")
	file := params(t, map[string]string{"path": path})
	for _, call := range []string{"watchFile", "watchFile", "unwatchFile"} {
		if _, err := s.Workspace(t.Context(), call, file); err != nil {
			t.Fatal(err)
		}
	}
	put(t, root, "new.txt", "hello")
	select {
	case got := <-changed:
		if !slices.Equal(got, []string{path}) {
			t.Fatalf("changed paths = %q", got)
		}
	case <-deadline:
		t.Fatal("missing file did not notify on creation")
	}
	select {
	case <-ready:
		got, err := s.Index(t.Context(), "list", req)
		if err != nil || !slices.Equal(got.([]string), []string{"new.txt"}) {
			t.Fatalf("updated index = %v, %v", got, err)
		}
	case <-deadline:
		t.Fatal("file creation did not update index")
	}
	if _, err := s.Workspace(t.Context(), "close", req); err != nil {
		t.Fatal(err)
	}
	got, err := s.Index(t.Context(), "list", req)
	if err != nil || len(got.([]string)) != 0 {
		t.Fatalf("closed index = %v, %v", got, err)
	}
}
