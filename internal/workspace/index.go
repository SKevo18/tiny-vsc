package workspace

import (
	"context"
	"io/fs"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"
)

const maxFiles = 1_000_000

type indexOptions struct {
	Excludes       []string `json:"excludes"`
	UseIgnoreFiles *bool    `json:"useIgnoreFiles"`
}

type index struct {
	root                 string
	refs                 int
	stopWatch, stopBuild context.CancelFunc
	options              indexOptions
	files                []string
	ready                bool
	pending              map[string]bool
}

func (e *index) close() {
	if e.stopWatch != nil {
		e.stopWatch()
	}
	if e.stopBuild != nil {
		e.stopBuild()
	}
}

// A settings change supersedes the old build. File changes during a build
// queue up instead, so ongoing writes can't starve the first index.ready.
func (s *Service) build(e *index, options *indexOptions) {
	if options != nil {
		e.options = *options
	}
	if e.stopBuild != nil {
		e.stopBuild()
	}
	e.pending = nil
	s.update(e)
}

func (s *Service) update(e *index) {
	ctx, cancel := context.WithCancel(context.Background())
	e.stopBuild = cancel
	old, options, pending := e.files, e.options, e.pending
	e.pending = nil
	s.work.Go(func() {
		defer cancel()
		started := time.Now()
		ignore := options.UseIgnoreFiles == nil || *options.UseIgnoreFiles
		w, err := newWalker(e.root, ignore, nil, options.Excludes)
		if err != nil {
			// A malformed user glob must not disable quick open.
			slog.Warn("ignoring invalid file excludes", "root", e.root, "error", err)
			w, err = newWalker(e.root, ignore, nil, nil)
		}
		paths := []string{}
		if err == nil {
			paths = w.index(ctx, old, pending)
		}
		s.mu.Lock()
		if ctx.Err() != nil {
			s.mu.Unlock()
			return
		}
		e.files, e.ready = paths, true
		s.mu.Unlock()
		s.emit("index.ready", map[string]any{"root": e.root, "count": len(paths), "elapsedMs": time.Since(started).Milliseconds()})
		s.mu.Lock()
		defer s.mu.Unlock()
		if ctx.Err() == nil {
			e.stopBuild = nil
			if len(e.pending) != 0 {
				s.update(e)
			}
		}
	})
}

func (w walker) index(ctx context.Context, old []string, pending map[string]bool) []string {
	if len(pending) == 0 || len(pending) >= maxChanges || len(old) == maxFiles {
		files := []string{}
		w.walk(ctx, nil, func(rel string, _ fs.FileMode) bool {
			files = append(files, rel)
			return len(files) < maxFiles
		})
		if ctx.Err() == nil {
			slices.Sort(files)
		}
		return files
	}
	// When a whole folder moves, a single pass over it covers its children.
	changed := make([]string, 0, len(pending))
	for rel := range pending {
		covered := false
		for i := range len(rel) {
			if rel[i] == '/' && pending[rel[:i]] {
				covered = true
				break
			}
		}
		if !covered {
			changed = append(changed, rel)
		}
	}
	// Mark old paths for deletion, then reconcile with the actual disk state.
	// The path and its descendants aren't necessarily adjacent (foo, foo.c, foo/a).
	edits := make(map[string]bool, len(changed))
	for _, rel := range changed {
		if _, ok := slices.BinarySearch(old, rel); ok {
			edits[rel] = false
		}
		prefix := rel + "/"
		start, _ := slices.BinarySearch(old, prefix)
		for _, path := range old[start:] {
			if !strings.HasPrefix(path, prefix) {
				break
			}
			edits[path] = false
		}
	}
	w.walk(ctx, changed, func(rel string, _ fs.FileMode) bool {
		if _, exists := edits[rel]; exists {
			delete(edits, rel)
		} else {
			edits[rel] = true
		}
		return len(edits) < 2*maxFiles
	})
	if len(edits) == 0 || ctx.Err() != nil {
		return old
	}
	keys := slices.Sorted(maps.Keys(edits))
	out := make([]string, 0, min(len(old)+len(keys), maxFiles))
	for _, path := range keys {
		i, found := slices.BinarySearch(old, path)
		out = append(out, old[:i]...)
		old = old[i:]
		if found {
			old = old[1:]
		}
		if edits[path] {
			out = append(out, path)
		}
	}
	out = append(out, old...)
	return out[:min(len(out), maxFiles)]
}
