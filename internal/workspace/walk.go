package workspace

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Both the initial walk and incremental updates apply the same filters, even
// when the workspace is a subdirectory of a larger repository.
type walker struct {
	root               string
	includes, excludes globs
	useIgnore          bool
}

func newWalker(root string, useIgnore bool, includes, excludes []string) (walker, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return walker{}, err
	}
	in, err := compileGlobs(includes, true)
	if err != nil {
		return walker{}, err
	}
	out, err := compileGlobs(excludes, false)
	if err != nil {
		return walker{}, err
	}
	return walker{root: filepath.ToSlash(abs), includes: in, excludes: out, useIgnore: useIgnore}, nil
}

func (w walker) accept(rules ignores, abs, rel, name string, dir bool) bool {
	if name == ".git" || w.excludes.matches(rel, name) {
		return false
	}
	if len(w.includes) != 0 {
		if w.includes.matches(rel, name) {
			return true
		}
		if !dir {
			return false
		}
	}
	return !rules.matches(abs, name, dir)
}

// walk visits non-directory entries, never following symlinks. When changed
// is nonempty only those paths (and their subtrees) need to be visited.
func (w walker) walk(ctx context.Context, changed []string, visit func(rel string, mode fs.FileMode) bool) {
	var rules ignores
	if w.useIgnore {
		rules = parentIgnores(filepath.FromSlash(w.root))
	}
	prefix := strings.TrimSuffix(w.root, "/") + "/"
	var descend func(string, ignores) bool
	descend = func(dir string, rules ignores) bool {
		if ctx.Err() != nil {
			return false
		}
		d, err := os.Open(filepath.FromSlash(dir))
		if err != nil {
			return true
		}
		entries, _ := d.ReadDir(-1) // Only the final index needs sorting.
		d.Close()
		if w.useIgnore {
			rules = rules.enter(filepath.FromSlash(dir), entries)
		}
		parent := strings.TrimSuffix(dir, "/") + "/"
		for _, entry := range entries {
			if ctx.Err() != nil {
				return false
			}
			name := entry.Name()
			abs := parent + name
			rel := abs[len(prefix):]
			if !w.accept(rules, abs, rel, name, entry.IsDir()) {
				continue
			}
			if entry.IsDir() {
				if !descend(abs, rules) {
					return false
				}
			} else if !visit(rel, entry.Type()) {
				return false
			}
		}
		return true
	}
	if len(changed) == 0 {
		descend(w.root, rules)
		return
	}
	// The same parent can have many siblings in a single watcher batch.
	parents := make(map[string]ignores)
	for _, rel := range changed {
		dir, scope := w.root, rules
		for part := range strings.SplitSeq(rel, "/") {
			if ctx.Err() != nil {
				return
			}
			if w.useIgnore {
				cached, ok := parents[dir]
				if !ok {
					cached = scope.enter(filepath.FromSlash(dir), nil)
					parents[dir] = cached
				}
				scope = cached
			}
			abs := strings.TrimSuffix(dir, "/") + "/" + part
			info, err := os.Lstat(filepath.FromSlash(abs))
			if err != nil {
				break
			}
			child := abs[len(prefix):]
			if !w.accept(scope, abs, child, part, info.IsDir()) {
				break
			}
			if child == rel {
				if info.IsDir() {
					if !descend(abs, scope) {
						return
					}
				} else if !visit(rel, info.Mode()) {
					return
				}
			} else if !info.IsDir() {
				break
			}
			dir = abs
		}
	}
}
