package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func put(t *testing.T, root, name, text string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestFindPrefersBasename(t *testing.T) {
	paths := []string{"src/components/button.tsx", "src/lib/main.rs", "docs/maintenance.md", "src/main.ts"}
	got := find(t.Context(), paths, "main", 10)
	if len(got) != 3 || got[0].Path != "src/main.ts" || !slices.ContainsFunc(got, func(m fileMatch) bool { return m.Path == "src/lib/main.rs" }) {
		t.Fatalf("find(main) = %+v", got)
	}
}

func TestFindLimitsAndPositions(t *testing.T) {
	got := find(t.Context(), []string{"a/foo.rs", "b/foo.rs", "c/foo.rs"}, "foo", 2)
	if len(got) != 2 || !slices.Equal(got[0].Positions, []int{2, 3, 4}) {
		t.Fatalf("find(foo) = %+v", got)
	}
}

func TestFindSmartTerms(t *testing.T) {
	paths := []string{"src/𐐀Café.ts", "src/cafe.ts", "lib/Café.js", "src/Café.test.ts"}
	for _, tc := range []struct {
		query, want string
		positions   []int
	}{
		{"^src/ Cafe !test", paths[0], []int{0, 1, 2, 3, 6, 7, 8, 9}},
		{"^src\\cafe.ts$", paths[1], []int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10}},
		{"'Café js$", paths[2], []int{4, 5, 6, 7, 9, 10}},
	} {
		got := find(t.Context(), paths, tc.query, 10)
		if len(got) != 1 || got[0].Path != tc.want || !slices.Equal(got[0].Positions, tc.positions) {
			t.Errorf("find(%q) = %+v, want %s %v", tc.query, got, tc.want, tc.positions)
		}
	}
}

func TestFindParallelTopMatches(t *testing.T) {
	paths := make([]string, 9000)
	for i := range paths {
		paths[i] = fmt.Sprintf("pkg/main%d.go", i)
	}
	paths[len(paths)-1] = "main.go"
	got := find(t.Context(), paths, "mn", 3)
	if len(got) != 3 || got[0].Path != "main.go" || got[1].Path != "pkg/main0.go" || got[2].Path != "pkg/main1.go" {
		t.Fatalf("top matches = %+v", got)
	}
}

func TestGlobs(t *testing.T) {
	for glob, expected := range map[string][]string{
		"*.ts":         {"**/*.ts"},
		"node_modules": {"**/node_modules", "**/node_modules/**"},
		"src/**":       {"src/**"},
	} {
		if got := normalizeGlob(glob); !slices.Equal(got, expected) {
			t.Errorf("normalizeGlob(%q) = %q, want %q", glob, got, expected)
		}
	}
}

func TestWalkRespectsIgnoreFiles(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(root, "config"))
	put(t, root, "config/git/ignore", "*.global\n")
	put(t, root, ".gitignore", "target/\n*.ignored\n")
	root = filepath.Join(root, "repo")
	put(t, root, ".git/HEAD", "")
	put(t, root, ".git/info/exclude", "ignored.txt\n")
	put(t, root, ".gitignore", "build/\n*.tmp\n")
	put(t, root, "src/.ignore", "!ok.tmp\n")
	for _, name := range []string{"src/a.rs", "src/b.pyc", "src/ok.tmp", "target/out", "build/out", "a.tmp", "b.ignored", "ignored.txt", "src/a.global"} {
		put(t, root, name, "")
	}
	w, err := newWalker(root, true, nil, []string{"**/*.pyc"})
	if err != nil {
		t.Fatal(err)
	}
	got := w.index(t.Context(), nil, nil)
	want := []string{".gitignore", "src/.ignore", "src/a.rs", "src/ok.tmp"}
	if !slices.Equal(got, want) {
		t.Fatalf("ignored walk = %q, want %q", got, want)
	}
	w, err = newWalker(root, false, []string{"/src", "*.tmp"}, []string{"*.{pyc,global}"})
	if err != nil {
		t.Fatal(err)
	}
	got = w.index(t.Context(), nil, nil)
	want = []string{"a.tmp", "src/.ignore", "src/a.rs", "src/ok.tmp"}
	if !slices.Equal(got, want) {
		t.Fatalf("filtered walk = %q, want %q", got, want)
	}
}

func TestIgnoreContentsAllowsNegatedChild(t *testing.T) {
	root := t.TempDir()
	put(t, root, ".gitignore", "sub/cache/**\n!sub/cache/keep.txt\n")
	put(t, root, "sub/cache/keep.txt", "")
	put(t, root, "sub/cache/ignored.txt", "")
	w, err := newWalker(root, true, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{".gitignore", "sub/cache/keep.txt"}
	if got := w.index(t.Context(), nil, nil); !slices.Equal(got, want) {
		t.Fatalf("walk = %q, want %q", got, want)
	}
}

func TestIncrementalDirectoryRename(t *testing.T) {
	root := t.TempDir()
	put(t, root, ".gitignore", "*.tmp\n")
	for _, name := range []string{"foo/a.go", "foo/b.tmp", "foo.c", "foo0", "z.go"} {
		put(t, root, name, "")
	}
	w, err := newWalker(root, true, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	old := w.index(t.Context(), nil, nil)
	if err := os.Rename(filepath.Join(root, "foo"), filepath.Join(root, "src")); err != nil {
		t.Fatal(err)
	}
	put(t, root, "src/bar.go", "")
	got := w.index(t.Context(), old, map[string]bool{"foo": true, "src": true, "src/bar.go": true})
	want := []string{".gitignore", "foo.c", "foo0", "src/a.go", "src/bar.go", "z.go"}
	if !slices.Equal(got, want) || !slices.Contains(old, "foo/a.go") {
		t.Errorf("renamed = %q, old = %q, want %q", got, old, want)
	}
}

func BenchmarkFind(b *testing.B) {
	paths := make([]string, 50_000)
	for i := range paths {
		name := []string{"CommandPalette.tsx", "repository.ts", "model.test.ts", "path.ts", "README.md"}[i%5]
		paths[i] = strings.Join([]string{"packages", fmt.Sprint(i), "src", "workbench", name}, "/")
	}
	ctx := context.Background()
	b.ReportAllocs()
	for b.Loop() {
		find(ctx, paths, "cmdp", 60)
	}
}
