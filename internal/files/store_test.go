package files

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestHistoryKeepsDistinctVersions(t *testing.T) {
	s := New(rpc.Paths{DataDir: t.TempDir()})
	for _, content := range []string{"one", "one", "two"} {
		request := fmt.Sprintf(`{"path":"/a.txt","content":%q}`, content)
		if _, err := s.History(t.Context(), "add", json.RawMessage(request)); err != nil {
			t.Fatal(err)
		}
	}
	result, err := s.History(t.Context(), "list", json.RawMessage(`{"path":"/a.txt"}`))
	if err != nil {
		t.Fatal(err)
	}
	entries := result.([]historyEntry)
	if len(entries) != 2 {
		t.Fatalf("saved versions = %+v, want two", entries)
	}
	for i, want := range []string{"one", "two"} {
		req := fmt.Sprintf(`{"path":"/a.txt","id":%q}`, entries[i].ID)
		if got, err := s.History(t.Context(), "read", json.RawMessage(req)); err != nil || got != want {
			t.Errorf("snapshot %d = %v, %v, want %s", i, got, err, want)
		}
	}
}

func TestHistoryRetentionAndUTF8Size(t *testing.T) {
	s := New(rpc.Paths{DataDir: t.TempDir()})
	var first historyEntry
	for i := range maxVersions + 1 {
		req := fmt.Sprintf(`{"path":"/a.txt","content":"é%d"}`, i%2)
		result, err := s.History(t.Context(), "add", json.RawMessage(req))
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			first = result.(historyEntry)
		}
	}
	if first.Size != 3 || !strings.HasSuffix(first.ID, first.Hash[:8]) {
		t.Errorf("unexpected snapshot metadata %+v", first)
	}
	req := fmt.Sprintf(`{"path":"/a.txt","id":%q}`, first.ID)
	if _, err := s.History(t.Context(), "read", json.RawMessage(req)); err == nil || rpc.ErrorOf(err).Code != "notFound" {
		t.Errorf("reading pruned snapshot = %v, want notFound", err)
	}
	result, err := s.History(t.Context(), "list", json.RawMessage(`{"path":"/a.txt"}`))
	if err != nil {
		t.Fatal(err)
	}
	entries := result.([]historyEntry)
	if len(entries) != maxVersions || entries[0].Hash == first.Hash || entries[len(entries)-1].Hash != first.Hash {
		t.Fatal("wrong snapshots retained")
	}
}

func TestConcurrentStatePersistsWithoutLosingKeys(t *testing.T) {
	paths := rpc.Paths{DataDir: filepath.Join(t.TempDir(), "State")}
	s := New(paths)
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Go(func() {
			req := fmt.Sprintf(`{"key":"k%d","value":9007199254740993}`, i)
			if _, err := s.Store(t.Context(), "set", json.RawMessage(req)); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	reopened := New(paths)
	for i := range 12 {
		if got := reopened.State(fmt.Sprintf("k%d", i)); string(got) != "9007199254740993" {
			t.Errorf("reloaded key k%d = %s", i, got)
		}
	}
	if _, err := reopened.Store(t.Context(), "delete", json.RawMessage(`{"key":"k0"}`)); err != nil {
		t.Fatal(err)
	}
	if err := reopened.Flush(); err != nil {
		t.Fatal(err)
	}
	if New(paths).State("k0") != nil {
		t.Fatal("flush resurrected a deleted key")
	}
}

func TestRecentWorkspacesAcrossWindows(t *testing.T) {
	paths := rpc.Paths{DataDir: t.TempDir()}
	s := New(paths)
	record := func(root string) {
		req := fmt.Sprintf(`{"root":%q}`, root)
		if _, err := s.Store(t.Context(), "recordWorkspace", json.RawMessage(req)); err != nil {
			t.Error(err)
		}
	}
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Go(func() { record(fmt.Sprintf("/project-%d", i)) })
	}
	wg.Wait()
	record("/project-4")
	reopened := New(paths)
	var recent []string
	if err := json.Unmarshal(reopened.State("recentWorkspaces"), &recent); err != nil {
		t.Fatal(err)
	}
	if len(recent) != 12 || recent[0] != "/project-4" || string(reopened.State("lastWorkspace")) != `"/project-4"` {
		t.Fatalf("reopened folders = %v, last = %s", recent, reopened.State("lastWorkspace"))
	}
	for i := range 12 {
		if !slices.Contains(recent, fmt.Sprintf("/project-%d", i)) {
			t.Fatalf("missing project %d in %v", i, recent)
		}
	}
}

func TestRecentWorkspaceLimitAndClear(t *testing.T) {
	paths := rpc.Paths{DataDir: t.TempDir()}
	s := New(paths)
	for i := range 31 {
		req := fmt.Sprintf(`{"root":"/folder-%d"}`, i)
		if _, err := s.Store(t.Context(), "recordWorkspace", json.RawMessage(req)); err != nil {
			t.Fatal(err)
		}
	}
	var recent []string
	if err := json.Unmarshal(New(paths).State("recentWorkspaces"), &recent); err != nil {
		t.Fatal(err)
	}
	if len(recent) != 30 || recent[0] != "/folder-30" || recent[29] != "/folder-1" {
		t.Fatalf("recent folders = %v, want folder-30 through folder-1", recent)
	}
	if _, err := s.Store(t.Context(), "set", json.RawMessage(`{"key":"recentWorkspaces","value":[]}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store(t.Context(), "recordWorkspace", json.RawMessage(`{"root":"/next"}`)); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(New(paths).State("recentWorkspaces"), &recent); err != nil || !slices.Equal(recent, []string{"/next"}) {
		t.Fatalf("after clearing and reopening: %v, %v", recent, err)
	}
}

func TestRejectsPathsInConfigNamesAndHistoryIDs(t *testing.T) {
	s := New(rpc.Paths{DataDir: t.TempDir(), ConfigDir: t.TempDir()})
	for _, req := range []string{`{"name":".env"}`, `{"name":"../settings.json"}`, `{"name":"..\\settings.json"}`} {
		if _, err := s.Store(t.Context(), "configPath", json.RawMessage(req)); err == nil || rpc.ErrorOf(err).Code != "invalidParams" {
			t.Errorf("configPath(%s) = %v, want invalidParams", req, err)
		}
	}
	if _, err := s.History(t.Context(), "read", json.RawMessage(`{"path":"foo","id":"../../secret"}`)); err == nil || rpc.ErrorOf(err).Code != "invalidParams" {
		t.Errorf("history traversal = %v, want invalidParams", err)
	}
}
