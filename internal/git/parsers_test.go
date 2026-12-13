package git

import (
	"math"
	"slices"
	"strings"
	"testing"
)

func TestPorcelainV2(t *testing.T) {
	out := "# branch.oid 1234\x00# branch.head main\x00# branch.upstream origin/main\x00# branch.ab +2 -1\x00# stash 3\x00" +
		"1 .M N... 100644 100644 100644 aaa bbb src/a b.rs\x00" +
		"2 R. N... 100644 100644 100644 aaa bbb R100 new.rs\x00old.rs\x00" +
		"u UU N... 100644 100644 100644 100644 a b c conflict.txt\x00" +
		"? untracked.txt\x00"
	s := parseStatus(out)
	b := s.Branch
	if b.Head == nil || *b.Head != "main" || b.Ahead != 2 || b.Behind != 1 || s.StashCount != 3 || s.Truncated {
		t.Fatalf("unexpected branch or stash status: %+v", s)
	}
	if len(s.Files) != 4 {
		t.Fatalf("expected four changes, got %+v", s.Files)
	}
	if f := s.Files[0]; f.Path != "src/a b.rs" || f.Index != "." || f.Worktree != "M" {
		t.Errorf("unexpected modified file: %+v", f)
	}
	if f := s.Files[1]; f.OrigPath == nil || *f.OrigPath != "old.rs" || f.Path != "new.rs" {
		t.Errorf("unexpected rename: %+v", f)
	}
	if !s.Files[2].Conflict || !s.Files[3].Untracked {
		t.Errorf("unexpected conflict and untracked entries: %+v", s.Files[2:])
	}
}

func TestDetachedAndTruncated(t *testing.T) {
	s := parseStatus("# branch.head (detached)\x00! ignored/\x00" + strings.Repeat("? new.txt\x00", maxStatusFiles))
	if !s.Branch.Detached || s.Branch.Head != nil || !s.Truncated || len(s.Files) != maxStatusFiles || !s.Files[0].Ignored {
		t.Errorf("detached=%t, truncated=%t, files=%d", s.Branch.Detached, s.Truncated, len(s.Files))
	}
}

func TestLogDecorations(t *testing.T) {
	got := parseRefs("HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0")
	want := []refName{{"head", "HEAD", true}, {"branch", "main", true}, {"remote", "origin/main", false}, {"tag", "v1.0", false}}
	if !slices.Equal(got, want) {
		t.Errorf("parseRefs = %+v, want %+v", got, want)
	}
}

func TestLogRecords(t *testing.T) {
	text := "aaa\x1fbbb ccc\x1fAnn\x1fann@x.io\x1f100\x1fBob\x1f200\x1f\x1fMerge it\x1e\n" +
		"bbb\x1f\x1fAnn\x1fann@x.io\x1f50\x1fAnn\x1f50\x1fHEAD\x1fRoot\x1e\n"
	commits := parseLog(text)
	if len(commits) != 2 || !slices.Equal(commits[0].Parents, []string{"bbb", "ccc"}) || commits[0].Subject != "Merge it" {
		t.Fatalf("unexpected merge history: %+v", commits)
	}
	if root := commits[1]; root.Parents == nil || len(root.Parents) != 0 || !slices.Equal(root.Refs, []refName{{"head", "HEAD", false}}) {
		t.Errorf("unexpected root: %+v", root)
	}
}

func TestPorcelainBlame(t *testing.T) {
	a, z := strings.Repeat("a", 40), strings.Repeat("0", 40)
	text := a + " 1 1 2\nauthor Ann\nauthor-mail <ann@x.io>\nauthor-time 1700000000\nsummary First\nfilename f.txt\n\tline one\n" +
		a + " 2 2\n\tline two\n" + z + " 3 3 1\nauthor Not Committed Yet\nauthor-mail <not.committed.yet>\n" +
		"author-time 1700000100\nsummary Version of f.txt from f.txt\nfilename f.txt\n\tline three\n"
	b := parseBlame(text)
	if !slices.Equal(b.Lines, []int{0, 0, 1}) || len(b.Commits) != 2 || b.Commits[0].Author != "Ann" || b.Commits[0].Email != "ann@x.io" || !b.Commits[1].Uncommitted {
		t.Errorf("unexpected blame: %+v", b)
	}
}

func TestAuthorsWeeksAndHotspots(t *testing.T) {
	text := "\x1eAnn\x1fann@x.io\x1f1772442000\x1f2026-03-02 10:00:00 +0100\n\n10\t2\tsrc/a.rs\n3\t0\tREADME.md\n" +
		"\x1eBob\x1fbob@x.io\x1f1773046800\x1f2026-03-09 10:00:00 +0100\n\n1\t1\tsrc/a.rs\n" +
		"\x1eAnn\x1fANN@x.io\x1f1773651600\x1f2026-03-16 22:30:00 +0100\n\n5\t5\tgone.rs\n"
	s := aggregate(text, map[string]struct{}{"src/a.rs": {}, "README.md": {}})
	if s.Totals.Commits != 3 || s.Totals.Authors != 2 || len(s.Weeks) != 3 || s.Punchcard[0][10] != 2 || s.Punchcard[0][22] != 1 {
		t.Fatalf("unexpected totals, weeks or punchcard: %+v", s)
	}
	if len(s.Authors) != 2 || s.Authors[0].Name != "Ann" || !slices.Equal(s.Authors[0].Weekly, []int{1, 0, 1}) || math.Abs(s.Authors[0].Index+s.Authors[1].Index-100) >= 1e-6 {
		t.Errorf("unexpected author contributions: %+v", s.Authors)
	}
	if len(s.Hotspots) != 2 || s.Hotspots[0].Path != "src/a.rs" || s.Hotspots[1].Path != "README.md" {
		t.Errorf("expected only current files in hotspots: %+v", s.Hotspots)
	}
}

func TestLocalDateAcrossYearBoundary(t *testing.T) {
	text := "\x1eAnn\x1fa@x\x1f1\x1f2025-12-28 23:30:00 -0700\n\n-\t-\timage.png\n" +
		"\x1eAnn\x1fa@x\x1f2\x1f2026-01-05 01:00:00 +0900\n"
	s := aggregate(text, nil)
	if len(s.Weeks) != 3 || s.Weeks[1].Start != "2025-12-29" || s.Weeks[1].Commits != 0 || s.Punchcard[6][23] != 1 || s.Totals.FilesTouched != 1 || s.Totals.Additions != 0 {
		t.Errorf("unexpected local dates or binary stats: %+v", s)
	}
}

func TestExtensions(t *testing.T) {
	for name, want := range map[string]string{"src/main.RS": "rs", "Makefile": "Makefile", ".gitignore": ".gitignore"} {
		if got := extensionOf(name); got != want {
			t.Errorf("extensionOf(%q) = %q, want %q", name, got, want)
		}
	}
}
