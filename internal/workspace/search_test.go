package workspace

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/SKevo18/tiny-vsc/internal/files"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestPreviewUTF16(t *testing.T) {
	line := "let café = find(café);"
	first := strings.Index(line, "find(")
	got := preview([]byte(line), 3, [][2]int{{first, first + 4}})
	if got.Line != 3 || got.Preview != line || !slices.Equal(got.Ranges, [][2]int{{11, 15}}) {
		t.Fatalf("preview = %+v", got)
	}
	line = "𐐀 café café"
	got = preview([]byte(line), 1, [][2]int{{5, 10}, {11, 16}})
	if !slices.Equal(got.Ranges, [][2]int{{3, 7}, {8, 12}}) {
		t.Fatalf("ranges = %v", got.Ranges)
	}
}

func TestPreviewTrimsLongLines(t *testing.T) {
	line := strings.Repeat("x", 1000) + "needle" + strings.Repeat("y", 1000)
	got := preview([]byte(line), 1, [][2]int{{1000, 1006}})
	if len(got.Preview) > previewMax+10 || got.PreviewOffset != 960 || !slices.Equal(got.Ranges, [][2]int{{40, 46}}) {
		t.Fatalf("preview = %+v", got)
	}
	line = strings.Repeat("€", 1000) + "needle" + strings.Repeat("€", 1000)
	got = preview([]byte(line), 1, [][2]int{{3000, 3006}})
	if !utf8.ValidString(got.Preview) || got.PreviewOffset+got.Ranges[0][0] != 1000 {
		t.Fatalf("split rune = %+v", got)
	}
}

func TestReplaceLiteralAndRegex(t *testing.T) {
	root := t.TempDir()
	put(t, root, "a.txt", "foo foo.bar foobar")
	for _, tc := range []struct {
		query             textQuery
		replacement, want string
	}{
		{textQuery{Pattern: new("foo.bar"), CaseSensitive: true}, "$1", "foo $1 foobar"},
		{textQuery{Pattern: new(`(f)oo`), IsRegex: true, WholeWord: true, CaseSensitive: true}, "${1}x", "fx $1 foobar"},
	} {
		m, err := compileQuery(tc.query, true)
		if err != nil {
			t.Fatal(err)
		}
		result, err := replace(t.Context(), root, m, tc.replacement, []string{"a.txt"})
		if err != nil || result.Replacements != 1 || result.Files != 1 || len(result.Errors) != 0 {
			t.Fatalf("replace = %+v, %v", result, err)
		}
		got, err := os.ReadFile(filepath.Join(root, "a.txt"))
		if err != nil || string(got) != tc.want {
			t.Fatalf("replaced = %q, %v, want %q", got, err, tc.want)
		}
	}
}

func TestReplacePreservesEncodingAndScope(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "repo")
	put(t, parent, "other", "café")
	put(t, root, "bin", "\x00café")
	put(t, root, "text", string(files.Encode("Café, caféine", "utf-16be", true)))
	s := New(nil)
	got, err := s.Search(t.Context(), "replace", params(t, map[string]any{
		"root": root, "paths": []string{"../other", "bin", "text", "absent"}, "replacement": "${word}!",
		"query": map[string]any{"pattern": `(?<word>café)`, "isRegex": true, "wholeWord": true},
	}))
	if err != nil {
		t.Fatal(err)
	}
	r := got.(replaceResult)
	if r.Replacements != 1 || r.Files != 1 || len(r.Errors) != 2 || !strings.HasPrefix(r.Errors[0], "../other:") || !strings.HasPrefix(r.Errors[1], "absent:") {
		t.Fatalf("replace = %+v", got)
	}
	for path, want := range map[string]string{"../other": "café", "bin": "\x00café", "text": string(files.Encode("Café!, caféine", "utf-16be", true))} {
		data, err := os.ReadFile(filepath.Join(root, path))
		if err != nil || string(data) != want {
			t.Errorf("%s = %q, %v, want %q", path, data, err, want)
		}
	}
}

func TestSearchStream(t *testing.T) {
	root := t.TempDir()
	put(t, root, "docs/utf16.txt", string(files.Encode("nothing\r\n𐐀 CAFÉ caféine café\r\n", "utf-16le", true)))
	put(t, root, "docs/bin.txt", "café\x00")
	put(t, root, "other.txt", "café")
	put(t, root, "docs/excluded.txt", "café")
	var found []fileMatches
	done := make(chan map[string]any, 1)
	s := New(func(topic string, payload any) {
		e := payload.(map[string]any)
		switch topic {
		case "search.results":
			found = append(found, e["files"].([]fileMatches)...)
		case "search.done":
			done <- e
		}
	})
	t.Cleanup(s.Close)
	ctx, cancel := context.WithCancel(t.Context())
	_, err := s.Search(ctx, "start", params(t, map[string]any{
		"root": root, "searchId": 7000000001, "query": map[string]any{"pattern": "café", "wholeWord": true},
		"includes": []string{"/docs/"}, "excludes": []string{"excluded.txt"}, "maxResults": 1,
	}))
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	select {
	case e := <-done:
		if e["searchId"] != uint64(7000000001) || e["cancelled"] != false || e["limitHit"] != true || e["fileCount"] != 1 || e["matchCount"] != 1 {
			t.Fatalf("search.done = %+v", e)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no search.done")
	}
	if len(found) != 1 || found[0].Path != "docs/utf16.txt" || len(found[0].Matches) != 1 {
		t.Fatalf("matches = %+v", found)
	}
	line := found[0].Matches[0]
	if line.Line != 2 || !slices.Equal(line.Ranges, [][2]int{{3, 7}, {16, 20}}) {
		t.Fatalf("line = %+v", line)
	}
}

func TestCancelOneSearch(t *testing.T) {
	root := t.TempDir()
	put(t, root, "example", "hello")
	done := make(chan map[string]any, 2)
	var s *Service
	s = New(func(topic string, payload any) {
		e := payload.(map[string]any)
		if topic == "search.results" && e["searchId"] == uint64(1) {
			if _, err := s.Search(t.Context(), "cancel", json.RawMessage(`{"searchId":1}`)); err != nil {
				t.Error(err)
			}
		}
		if topic == "search.done" {
			done <- e
		}
	})
	t.Cleanup(s.Close)
	for _, id := range []int{1, 2} {
		_, err := s.Search(t.Context(), "start", params(t, map[string]any{"root": root, "searchId": id, "query": map[string]string{"pattern": "hello"}}))
		if err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		select {
		case e := <-done:
			if e["cancelled"] != (e["searchId"] == uint64(1)) {
				t.Errorf("unexpected cancellation: %+v", e)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no search.done")
		}
	}
}

func TestSearchInvalidPatterns(t *testing.T) {
	s := New(nil)
	for _, tc := range []struct{ pattern, glob, code string }{{"(", "", "invalidPattern"}, {`a\nb`, "", "invalidPattern"}, {"foo", "[", "invalidParams"}} {
		_, err := s.Search(t.Context(), "start", params(t, map[string]any{"root": t.TempDir(), "searchId": 1, "query": map[string]any{"pattern": tc.pattern, "isRegex": true}, "includes": []string{tc.glob}}))
		if err == nil || rpc.ErrorOf(err).Code != tc.code {
			t.Errorf("pattern %q, glob %q returned %v, want %s", tc.pattern, tc.glob, err, tc.code)
		}
	}
}
