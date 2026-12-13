package workspace

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/encoding/unicode"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const (
	previewMax = 300
	perFileMax = 1000
	perLineMax = 100
)

type textQuery struct {
	Pattern       *string `json:"pattern"`
	IsRegex       bool    `json:"isRegex"`
	CaseSensitive bool    `json:"caseSensitive"`
	WholeWord     bool    `json:"wholeWord"`
}

type searchRun struct{ cancel context.CancelFunc }

type lineMatch struct {
	Line          int      `json:"line"`
	Preview       string   `json:"preview"`
	PreviewOffset int      `json:"previewOffset"`
	Ranges        [][2]int `json:"ranges"`
}

type fileMatches struct {
	Path    string      `json:"path"`
	Matches []lineMatch `json:"matches"`
}

// Search starts independent searches, cancels by search ID, or replaces text on disk.
func (s *Service) Search(ctx context.Context, name string, p json.RawMessage) (any, error) {
	switch name {
	case "start", "cancel", "replace":
	default:
		return nil, rpc.Unknown(name)
	}
	var req struct {
		ID             *uint64   `json:"searchId"`
		Root           string    `json:"root"`
		Query          textQuery `json:"query"`
		Includes       []string  `json:"includes"`
		Excludes       []string  `json:"excludes"`
		UseIgnoreFiles bool      `json:"useIgnoreFiles"`
		MaxResults     int       `json:"maxResults"`
		Replacement    *string   `json:"replacement"`
		Paths          []string  `json:"paths"`
	}
	req.UseIgnoreFiles, req.MaxResults = true, 20_000
	if err := rpc.Decode(p, &req); err != nil {
		return nil, err
	}
	if name != "replace" && req.ID == nil {
		return nil, rpc.Fail("invalidParams", "missing searchId")
	}
	if name == "cancel" {
		s.mu.Lock()
		if run := s.searches[*req.ID]; run != nil {
			run.cancel()
		}
		s.mu.Unlock()
		return nil, nil
	}
	if req.Root == "" || req.Query.Pattern == nil || req.MaxResults < 0 {
		return nil, rpc.Fail("invalidParams", "expected root, query.pattern and non-negative maxResults")
	}
	matcher, err := compileQuery(req.Query, name == "replace")
	if err != nil {
		return nil, err
	}
	if name == "replace" {
		if req.Replacement == nil || req.Paths == nil {
			return nil, rpc.Fail("invalidParams", "missing replacement or paths")
		}
		return replace(ctx, req.Root, matcher, *req.Replacement, req.Paths)
	}
	w, err := newWalker(req.Root, req.UseIgnoreFiles, req.Includes, req.Excludes)
	if err != nil {
		return nil, err
	}
	id := *req.ID
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, context.Canceled
	}
	if prev := s.searches[id]; prev != nil {
		prev.cancel()
	}
	// The search outlives the RPC that started it, not the editor service.
	searchCtx, cancel := context.WithCancel(context.Background())
	run := &searchRun{cancel: cancel}
	s.searches[id] = run
	s.work.Go(func() {
		defer cancel()
		s.runSearch(searchCtx, id, run, w, matcher, req.MaxResults)
	})
	return map[string]uint64{"searchId": id}, nil
}

func (s *Service) runSearch(ctx context.Context, id uint64, run *searchRun, w walker, m *textMatcher, limit int) {
	started := time.Now()
	// Hitting the result limit stops the workers without marking the search cancelled.
	workCtx, stop := context.WithCancel(ctx)
	defer stop()
	results := make(chan fileMatches, 16)
	go func() {
		defer close(results)
		if limit == 0 {
			return
		}
		paths := make(chan string, 64)
		var workers sync.WaitGroup
		for range min(runtime.GOMAXPROCS(0), 12) {
			workers.Go(func() {
				var scanner fileScanner
				for rel := range paths {
					if workCtx.Err() != nil {
						return
					}
					lines := scanner.search(workCtx, filepath.Join(w.root, rel), m, min(perFileMax, limit))
					if len(lines) == 0 {
						continue
					}
					select {
					case results <- fileMatches{rel, lines}:
					case <-workCtx.Done():
						return
					}
				}
			})
		}
		w.walk(workCtx, nil, func(rel string, mode fs.FileMode) bool {
			if !mode.IsRegular() {
				return true
			}
			select {
			case paths <- rel:
				return true
			case <-workCtx.Done():
				return false
			}
		})
		close(paths)
		workers.Wait()
	}()
	var batch []fileMatches
	var count, files int
	flush := func() {
		if len(batch) != 0 && ctx.Err() == nil {
			s.emit("search.results", map[string]any{"searchId": id, "files": batch})
		}
		batch = nil
	}
	ticker := time.NewTicker(60 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			flush()
		case result, ok := <-results:
			if !ok {
				flush()
				s.mu.Lock()
				current := s.searches[id] == run
				if current {
					delete(s.searches, id)
				}
				s.mu.Unlock()
				if current {
					s.emit("search.done", map[string]any{"searchId": id, "matchCount": count, "fileCount": files,
						"limitHit": count >= limit, "cancelled": ctx.Err() != nil, "elapsedMs": time.Since(started).Milliseconds()})
				}
				return
			}
			if workCtx.Err() != nil {
				continue
			}
			result.Matches = result.Matches[:min(len(result.Matches), limit-count)]
			count += len(result.Matches)
			files++
			batch = append(batch, result)
			if count >= limit {
				stop()
			}
			if len(batch) == 200 {
				flush()
			}
		}
	}
}

// Each worker reuses its read buffer, including across small files with no hits.
type fileScanner struct {
	reader   *bufio.Reader
	longLine []byte
	folded   []byte
}

func (s *fileScanner) search(ctx context.Context, path string, m *textMatcher, limit int) []lineMatch {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	if s.reader == nil {
		s.reader = bufio.NewReaderSize(file, 64*1024)
	} else {
		s.reader.Reset(file)
	}
	r := s.reader
	head, _ := r.Peek(8192)
	switch {
	case bytes.HasPrefix(head, []byte("\xff\xfe")), bytes.HasPrefix(head, []byte("\xfe\xff")):
		r = bufio.NewReader(unicode.UTF16(unicode.LittleEndian, unicode.UseBOM).NewDecoder().Reader(r))
	case bytes.IndexByte(head, 0) >= 0:
		return nil
	case bytes.HasPrefix(head, []byte("\xef\xbb\xbf")):
		r.Discard(3)
	}
	var matches []lineMatch
	var ranges [perLineMax][2]int
	for line := 1; len(matches) < limit && ctx.Err() == nil; line++ {
		chunk, err := r.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			s.longLine = s.longLine[:0]
			for err == bufio.ErrBufferFull {
				if ctx.Err() != nil || bytes.IndexByte(chunk, 0) >= 0 {
					return nil
				}
				s.longLine = append(s.longLine, chunk...)
				chunk, err = r.ReadSlice('\n')
			}
			chunk = append(s.longLine, chunk...)
		}
		if err != nil && err != io.EOF {
			return nil
		}
		if len(chunk) == 0 {
			break
		}
		if bytes.IndexByte(chunk, 0) >= 0 {
			return nil
		}
		chunk = bytes.TrimRight(chunk, "\r\n")
		if hits := m.ranges(chunk, ranges[:0], &s.folded); len(hits) > 0 {
			matches = append(matches, preview(chunk, line, hits))
		}
		if err == io.EOF {
			break
		}
	}
	return matches
}

func utf16Length(data []byte) int {
	units := 0
	for len(data) > 0 {
		r, size := utf8.DecodeRune(data)
		units += utf16.RuneLen(r)
		data = data[size:]
	}
	return units
}

// Keep the first match intact, never split a UTF-8 rune, and report columns
// in Monaco's UTF-16 code units, not bytes or Unicode code points.
func preview(line []byte, number int, ranges [][2]int) lineMatch {
	start := 0
	if len(line) > previewMax {
		start = max(0, ranges[0][0]-40)
	}
	for start > 0 && !utf8.RuneStart(line[start]) {
		start--
	}
	end := min(len(line), max(start+previewMax, ranges[0][1]))
	for end < len(line) && !utf8.RuneStart(line[end]) {
		end++
	}
	out := lineMatch{Line: number, Preview: string(line[start:end]), PreviewOffset: utf16Length(line[:start]), Ranges: make([][2]int, 0, len(ranges))}
	pos, col := start, 0
	for _, hit := range ranges {
		if hit[0] >= end {
			break
		}
		col += utf16Length(line[pos:hit[0]])
		pos = min(end, hit[1])
		last := col + utf16Length(line[hit[0]:pos])
		out.Ranges = append(out.Ranges, [2]int{col, last})
		col = last
	}
	return out
}
