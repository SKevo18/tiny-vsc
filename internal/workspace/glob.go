package workspace

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/bmatcuk/doublestar/v4"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// A bare name in a VS Code include/exclude matches at any depth. Folder
// patterns also select their contents. A leading slash anchors at the root.
func normalizeGlob(pattern string) []string {
	pattern = strings.TrimRight(strings.ReplaceAll(strings.TrimPrefix(strings.TrimSpace(pattern), "./"), `\`, "/"), "/")
	if !strings.Contains(pattern, "/") && !strings.HasPrefix(pattern, "**") {
		pattern = "**/" + pattern
	}
	base := pattern[strings.LastIndexByte(pattern, '/')+1:]
	if strings.HasSuffix(pattern, "/**") || strings.Contains(pattern, "*") && strings.Contains(base, ".") {
		return []string{pattern}
	}
	return []string{pattern, pattern + "/**"}
}

type glob struct {
	pattern                            string
	basename, literal, dirOnly, negate bool
}

func compileGlob(pattern string) glob {
	return glob{pattern: strings.TrimPrefix(pattern, "/"), basename: !strings.Contains(pattern, "/"), literal: !strings.ContainsAny(pattern, `*?[{\`)}
}

func (g glob) matches(rel, name string) bool {
	if g.basename {
		rel = name
	}
	if g.literal {
		return rel == g.pattern
	}
	return doublestar.MatchUnvalidated(g.pattern, rel)
}

type globs []glob

func compileGlobs(raw []string, expandDirectories bool) (globs, error) {
	var patterns globs
	for _, text := range raw {
		if strings.TrimSpace(text) == "" {
			continue
		}
		for _, pattern := range normalizeGlob(text) {
			if !doublestar.ValidatePattern(pattern) {
				return nil, rpc.Fail("invalidParams", "invalid glob: "+text)
			}
			if base, ok := strings.CutPrefix(pattern, "**/"); ok && !strings.Contains(base, "/") {
				pattern = base
			}
			patterns = append(patterns, compileGlob(pattern))
			// A matching excluded directory is never descended into.
			if !expandDirectories {
				break
			}
		}
	}
	return patterns, nil
}

func (g globs) matches(rel, name string) bool {
	for _, p := range g {
		if p.matches(rel, name) {
			return true
		}
	}
	return false
}

// Ignore rules are scoped to a directory. Keep both positive and negative
// matches so !foo in a child file can undo a rule from a parent directory.
type rules struct {
	parent   *rules
	base     string
	patterns globs
}

func loadRules(parent *rules, base, path string) *rules {
	data, err := os.ReadFile(path)
	if err != nil {
		return parent
	}
	var patterns globs
	for line := range strings.SplitSeq(strings.TrimPrefix(string(data), "\ufeff"), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.HasPrefix(line, "#") {
			continue
		}
		for strings.HasSuffix(line, " ") && !strings.HasSuffix(line, `\ `) {
			line = line[:len(line)-1]
		}
		line, negate := strings.CutPrefix(line, "!")
		line, dirOnly := strings.CutSuffix(line, "/")
		if line == "" || !doublestar.ValidatePattern(line) {
			continue
		}
		// In ignore files a trailing /** matches the contents, not the
		// directory itself. Keep it traversable for later negations.
		if strings.HasSuffix(line, "/**") {
			line += "/*"
		}
		g := compileGlob(line)
		g.negate, g.dirOnly = negate, dirOnly
		patterns = append(patterns, g)
	}
	if len(patterns) == 0 {
		return parent
	}
	return &rules{parent: parent, base: base, patterns: patterns}
}

// Directory rules take precedence over gitignore, then repository excludes
// and finally global Git settings. Within a file the last matching line wins.
type ignores struct{ local, git, exclude *rules }

func (i ignores) matches(abs, name string, dir bool) bool {
	for _, group := range [...]*rules{i.local, i.git, i.exclude} {
		for r := group; r != nil; r = r.parent {
			rel := strings.TrimPrefix(abs[len(r.base):], "/")
			for n := len(r.patterns) - 1; n >= 0; n-- {
				p := r.patterns[n]
				if p.dirOnly && !dir {
					continue
				}
				if p.matches(rel, name) {
					return !p.negate
				}
			}
		}
	}
	return false
}

func globalExclude() string {
	home, _ := os.UserHomeDir()
	xdg := os.Getenv("XDG_CONFIG_HOME")
	if xdg == "" {
		xdg = filepath.Join(home, ".config")
	}
	for _, config := range []string{filepath.Join(home, ".gitconfig"), filepath.Join(xdg, "git", "config")} {
		data, err := os.ReadFile(config)
		if err != nil {
			continue
		}
		core := false
		for line := range strings.SplitSeq(string(data), "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "[") {
				core = strings.EqualFold(line, "[core]")
			}
			if !core {
				continue
			}
			key, value, ok := strings.Cut(line, "=")
			if ok && strings.EqualFold(strings.TrimSpace(key), "excludesFile") {
				file := strings.Trim(strings.TrimSpace(value), `"`)
				if rest, ok := strings.CutPrefix(file, "~/"); ok {
					return filepath.Join(home, rest)
				}
				return file
			}
		}
	}
	return filepath.Join(xdg, "git", "ignore")
}

func (i ignores) enter(dir string, entries []os.DirEntry) ignores {
	base := filepath.ToSlash(dir)
	var ignore, gitignore, repo bool
	if entries == nil {
		ignore, gitignore, repo = true, true, true
	} else {
		for _, e := range entries {
			switch e.Name() {
			case ".ignore":
				ignore = e.Type().IsRegular()
			case ".gitignore":
				gitignore = e.Type().IsRegular()
			case ".git":
				repo = e.IsDir()
			}
		}
	}
	if ignore {
		i.local = loadRules(i.local, base, filepath.Join(dir, ".ignore"))
	}
	if gitignore {
		i.git = loadRules(i.git, base, filepath.Join(dir, ".gitignore"))
	}
	if repo {
		i.exclude = loadRules(i.exclude, base, filepath.Join(dir, ".git", "info", "exclude"))
	}
	return i
}

func parentIgnores(root string) ignores {
	var dirs []string
	for dir := filepath.Dir(root); dir != root; dir = filepath.Dir(dir) {
		dirs = append(dirs, dir)
		if filepath.Dir(dir) == dir {
			break
		}
	}
	i := ignores{exclude: loadRules(nil, filepath.ToSlash(root), globalExclude())}
	for n := len(dirs) - 1; n >= 0; n-- {
		i = i.enter(dirs[n], nil)
	}
	return i
}
