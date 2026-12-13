package files

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestDecode(t *testing.T) {
	for _, tc := range []struct {
		data, text, label string
		bom, binary       bool
	}{
		{"\xef\xbb\xbfhi", "hi", "utf-8", true, false},
		{"PNG\x00\x00data", "", "binary", false, true},
		{"caf\xe9 \x80\x81", "café €\u0081", "windows-1252", false, false},
		{"\xff\xfeh\x00\xe9\x00\x34\xd8\x1e\xdd", "hé\U0001d11e", "utf-16le", true, false},
		{"\xfe\xff\x00h\x00\xe9\xd8\x34\xdd\x1e", "hé\U0001d11e", "utf-16be", true, false},
	} {
		t.Run(tc.label, func(t *testing.T) {
			text, encoding, bom, binary := Decode([]byte(tc.data))
			if text != tc.text || encoding != tc.label || bom != tc.bom || binary != tc.binary {
				t.Fatalf("Decode(%q) = %q, %q, %v, %v", tc.data, text, encoding, bom, binary)
			}
			if !binary {
				if got := Encode(text, encoding, bom); string(got) != tc.data {
					t.Errorf("Encode(%q, %q, %v) = %q, want %q", text, encoding, bom, got, tc.data)
				}
			}
		})
	}
	if got := Encode("€中", "windows-1252", true); string(got) != "\x80&#20013;" {
		t.Errorf("Windows-1252 fallback = %q", got)
	}
}

func put(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func wantFile(t *testing.T, path, text string) {
	t.Helper()
	got, err := os.ReadFile(path)
	if err != nil || string(got) != text {
		t.Fatalf("ReadFile(%q) = %q, %v, want %q", path, got, err, text)
	}
}

func TestRenameRefusesOverwriteAndAllowsCaseChange(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "a.txt"), filepath.Join(dir, "b.txt")
	put(t, a, "a")
	put(t, b, "b")
	if err := transfer(t.Context(), a, b, false, false); err == nil || rpc.ErrorOf(err).Code != "exists" {
		t.Fatalf("rename collision = %v, want exists", err)
	}
	wantFile(t, b, "b")
	upper := filepath.Join(dir, "A.txt")
	if err := transfer(t.Context(), a, upper, false, false); err != nil {
		t.Fatal(err)
	}
	wantFile(t, upper, "a")
	items, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.Name() == "a.txt" {
			t.Error("case-only rename left lowercase name")
		}
	}
}

func TestCopyAndRenameOverwrite(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "pythonrc.py")
	target := filepath.Join(dir, "storage", "pythonrc.py")
	put(t, source, "new")
	put(t, target, "old")
	if err := transfer(t.Context(), source, target, true, false); err == nil || rpc.ErrorOf(err).Code != "exists" {
		t.Fatalf("copy collision = %v, want exists", err)
	}
	wantFile(t, target, "old")
	if err := transfer(t.Context(), source, target, true, true); err != nil {
		t.Fatal(err)
	}
	wantFile(t, target, "new")
	folder := filepath.Join(dir, "folder")
	put(t, filepath.Join(folder, "stale"), "stale")
	if err := transfer(t.Context(), source, folder, true, true); err != nil {
		t.Fatal(err)
	}
	wantFile(t, folder, "new")
	moved := filepath.Join(dir, "moved")
	put(t, filepath.Join(moved, "nested"), "stale")
	if err := transfer(t.Context(), target, moved, false, true); err != nil {
		t.Fatal(err)
	}
	wantFile(t, moved, "new")
	if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("old target still present: %v", err)
	}
	if err := transfer(t.Context(), filepath.Dir(target), dir, true, true); err == nil {
		t.Fatal("allowed replacing parent with its child")
	}
	wantFile(t, source, "new")
}

func TestSymlinkAndHardLinkMetadata(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("hard link counts are only available on Unix")
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "a.txt")
	put(t, file, "a")
	if err := os.Link(file, filepath.Join(dir, "b.txt")); err != nil {
		t.Fatal(err)
	}
	for link, target := range map[string]string{"link": "a.txt", "broken": "missing", "parent": "."} {
		if err := os.Symlink(target, filepath.Join(dir, link)); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := readDir(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]attributes{}
	for _, item := range entries {
		got[item.Name] = item.attributes
	}
	for name, want := range map[string]attributes{
		"a.txt":  {Kind: "file", Links: 2},
		"link":   {Kind: "file", Symlink: true, SymlinkTarget: "a.txt"},
		"broken": {Kind: "other", Symlink: true, SymlinkTarget: "missing"},
		"parent": {Kind: "dir", Symlink: true, SymlinkTarget: "."},
	} {
		if got[name] != want {
			t.Errorf("entry %s = %+v, want %+v", name, got[name], want)
		}
		if st := stat(filepath.Join(dir, name)); st == nil || st.attributes != want {
			t.Errorf("stat %s = %+v, want %+v", name, st, want)
		}
	}
}

func TestTransfersThroughSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks may require administrator privileges")
	}
	dir := t.TempDir()
	source, target := filepath.Join(dir, "source"), filepath.Join(dir, "target")
	put(t, filepath.Join(source, "file"), "new")
	put(t, target, "original")
	alias := filepath.Join(dir, "alias")
	if err := os.Symlink(source, alias); err != nil {
		t.Fatal(err)
	}
	if err := transfer(t.Context(), source, filepath.Join(alias, "deep", "nested"), true, true); err == nil {
		t.Fatal("copied folder into itself through symlink")
	}
	if err := os.Symlink("missing", filepath.Join(source, "broken")); err != nil {
		t.Fatal(err)
	}
	if err := transfer(t.Context(), source, target, true, true); err == nil {
		t.Fatal("copy unexpectedly succeeded for broken source")
	}
	wantFile(t, target, "original")
	if err := deletePath(t.Context(), alias, false); err != nil {
		t.Fatal(err)
	}
	wantFile(t, filepath.Join(source, "file"), "new")
}

func TestReadFileLimitsAndBOM(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sample")
	put(t, path, "\xef\xbb\xbfhi")
	if data, err := readFile(path, true); err != nil || data != "77u/aGk=" {
		t.Fatalf("binary read = %v, %v", data, err)
	}
	if err := os.Truncate(path, maxFileSize+1); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []bool{false, true} {
		if _, err := readFile(path, raw); err == nil || rpc.ErrorOf(err).Code != "tooLarge" {
			t.Errorf("oversized read (raw=%v) = %v, want tooLarge", raw, err)
		}
	}
	data := append(bytes.Repeat([]byte{'a'}, 8192), 0)
	if _, _, _, binary := Decode(data); binary {
		t.Fatal("binary sniff crossed 8192-byte boundary")
	}
}
