package git

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Keep setup entirely inside a disposable repository, independent of global hooks and signing.
func initRepo(t *testing.T) string {
	t.Helper()
	repo := t.TempDir()
	gitCommand(t, repo, "init", "-q", "-b", "main")
	gitCommand(t, repo, "config", "user.name", "Test User")
	gitCommand(t, repo, "config", "user.email", "test@example.com")
	gitCommand(t, repo, "config", "commit.gpgsign", "false")
	return repo
}

func gitCommand(t *testing.T, repo string, args ...string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "git", args...)
	cmd.Dir = repo
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull,
		"GIT_AUTHOR_DATE=2026-03-02T10:00:00+01:00", "GIT_COMMITTER_DATE=2026-03-02T10:00:00+01:00")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
}

func writeFile(t *testing.T, repo, path, text string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(repo, path), []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func gitRPC(t *testing.T, repo, name string, args map[string]any) any {
	t.Helper()
	if args == nil {
		args = make(map[string]any)
	}
	args["repo"] = repo
	raw, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	result, err := New("test").Git(t.Context(), name, raw)
	if err != nil {
		t.Fatalf("git.%s: %v", name, err)
	}
	return result
}

func TestReadsRealRepository(t *testing.T) {
	repo := initRepo(t)
	writeFile(t, repo, "a.txt", "one")
	gitCommand(t, repo, "add", "a.txt")
	gitCommand(t, repo, "commit", "-qm", "first")
	writeFile(t, repo, "a.txt", "two")
	writeFile(t, repo, "b.txt", "new")
	s := gitRPC(t, repo, "status", nil).(repoStatus)
	if s.Branch.Head == nil || *s.Branch.Head != "main" || len(s.Files) != 2 || s.State != nil {
		t.Errorf("unexpected repository status: %+v", s)
	}
	b := gitRPC(t, repo, "blame", map[string]any{"path": "a.txt", "content": "editor version\n"}).(fileBlame)
	if len(b.Lines) != 1 || !b.Commits[b.Lines[0]].Uncommitted {
		t.Errorf("unsaved edit not reflected in blame: %+v", b)
	}
}

func TestBinaryAndEmptyIndexBlobs(t *testing.T) {
	repo := initRepo(t)
	writeFile(t, repo, "empty", "")
	writeFile(t, repo, "binary", "\x00\xff")
	writeFile(t, repo, "a.Go", "first\nsecond")
	gitCommand(t, repo, "add", "empty", "binary", "a.Go")
	for path, bytes := range map[string]any{"binary": "AP8=", "empty": "", "absent": nil} {
		got := gitRPC(t, repo, "showBytes", map[string]any{"rev": "", "path": path})
		if got != bytes {
			t.Errorf("showBytes(%s) = %v, want %v", path, got, bytes)
		}
	}
	got := gitRPC(t, repo, "show", map[string]any{"rev": "", "path": "binary"}).(showResult)
	if !got.Exists || !got.Binary || got.Content != "" {
		t.Errorf("unexpected binary preview: %+v", got)
	}
	langs := gitRPC(t, repo, "languages", nil).([]language)
	if !slices.Equal(langs, []language{{"go", 1, 2, 12}, {"empty", 1, 0, 0}}) {
		t.Errorf("unexpected text file counts: %+v", langs)
	}
}
