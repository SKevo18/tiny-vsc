package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"unicode/utf8"

	"github.com/SKevo18/tiny-vsc/internal/files"
)

type replaceResult struct {
	Replacements int      `json:"replacements"`
	Files        int      `json:"files"`
	Errors       []string `json:"errors"`
}

func replace(ctx context.Context, root string, m *textMatcher, replacement string, paths []string) (replaceResult, error) {
	out := replaceResult{Errors: []string{}}
	if len(paths) == 0 {
		return out, nil
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		for _, path := range paths {
			out.Errors = append(out.Errors, fmt.Sprintf("%s: %v", path, err))
		}
		return out, nil
	}
	defer dir.Close()
	results := make([]struct {
		count int
		err   error
	}, len(paths))
	jobs := make(chan int)
	var workers sync.WaitGroup
	for range min(len(paths), runtime.GOMAXPROCS(0), 8) {
		workers.Go(func() {
			for i := range jobs {
				results[i].count, results[i].err = replaceFile(ctx, dir, filepath.FromSlash(paths[i]), m, replacement)
			}
		})
	}
	seen := make(map[string]bool, len(paths))
	for i, path := range paths {
		if ctx.Err() != nil {
			break
		}
		key := filepath.Clean(path)
		if seen[key] {
			continue
		}
		seen[key] = true
		jobs <- i
	}
	close(jobs)
	workers.Wait()
	for i, r := range results {
		if r.err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("%s: %v", paths[i], r.err))
		} else if r.count > 0 {
			out.Replacements += r.count
			out.Files++
		}
	}
	return out, ctx.Err()
}

func replaceFile(ctx context.Context, root *os.Root, path string, m *textMatcher, replacement string) (int, error) {
	data, err := root.ReadFile(path)
	if err != nil {
		return 0, err
	}
	text, encoding, bom, binary := files.Decode(data)
	if binary {
		return 0, nil
	}
	var out []byte
	count, pos := 0, 0
	for _, loc := range m.re.FindAllStringSubmatchIndex(text, -1) {
		start, end := loc[0], loc[1]
		if m.whole && (!wordBoundary(text, start) || !wordBoundary(text, end)) {
			continue
		}
		if count == 0 {
			out = make([]byte, 0, len(text))
		}
		out = append(out, text[pos:start]...)
		if m.regex {
			out = m.re.ExpandString(out, replacement, text, loc)
		} else {
			out = append(out, replacement...)
		}
		count++
		pos = end
	}
	if count == 0 {
		return 0, nil
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	out = append(out, text[pos:]...)
	if encoding != "utf-8" || bom {
		out = files.Encode(string(out), encoding, bom)
	}
	return count, root.WriteFile(path, out, 0o666)
}

func wordBoundary(text string, pos int) bool {
	before, _ := utf8.DecodeLastRuneInString(text[:pos])
	after, _ := utf8.DecodeRuneInString(text[pos:])
	return word(before) != word(after)
}
