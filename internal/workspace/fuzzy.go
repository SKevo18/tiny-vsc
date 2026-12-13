package workspace

import (
	"cmp"
	"container/heap"
	"context"
	"runtime"
	"slices"
	"strings"
	"sync"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

type fileMatch struct {
	Path      string `json:"path"`
	Score     int    `json:"score"`
	Positions []int  `json:"positions"`
}

type atom struct {
	needle                               []rune
	negative, prefix, suffix, contiguous bool
	fold, normalize                      bool
}

// Each space-separated term has its own smart-case and accent settings.
// A leading ! negates a substring, ' requests contiguous text, and ^ and $
// anchor the term to the beginning and end of the path.
func parsePattern(query string) []atom {
	var terms []atom
	for _, raw := range strings.Fields(query) {
		var a atom
		raw, a.negative = strings.CutPrefix(raw, "!")
		raw, a.prefix = strings.CutPrefix(raw, "^")
		if !a.prefix {
			raw, a.contiguous = strings.CutPrefix(raw, "'")
		}
		raw, a.suffix = strings.CutSuffix(raw, "$")
		if raw == "" {
			continue
		}
		if a.contiguous && a.suffix {
			a.prefix = true
		}
		a.contiguous = a.contiguous || a.prefix || a.suffix || a.negative
		a.needle, a.fold, a.normalize = []rune(raw), true, true
		for _, ch := range a.needle {
			if unicode.IsUpper(ch) {
				a.fold = false
			}
			if stripAccent(ch) != ch {
				a.normalize = false
			}
		}
		terms = append(terms, a)
	}
	return terms
}

func stripAccent(ch rune) rune {
	if ch < utf8.RuneSelf {
		return ch
	}
	if decomp := norm.NFD.PropertiesString(string(ch)).Decomposition(); len(decomp) > 0 {
		if base, _ := utf8.DecodeRune(decomp); unicode.In(base, unicode.Latin) {
			return base
		}
	}
	return ch
}

func (a *atom) char(ch rune) rune {
	if ch >= utf8.RuneSelf {
		if a.normalize {
			ch = stripAccent(ch)
		}
		if a.fold {
			ch = unicode.ToLower(ch)
		}
	} else if a.fold && ch >= 'A' && ch <= 'Z' {
		ch += 'a' - 'A'
	}
	return ch
}

// Reject non-subsequences before doing any scoring work.
func (a *atom) possible(text string) bool {
	if len(a.needle) > len(text) {
		return false
	}
	j := 0
	for _, ch := range text {
		if a.char(ch) == a.needle[j] {
			j++
			if j == len(a.needle) {
				return true
			}
		} else if a.prefix {
			return false
		}
	}
	return false
}

func boundaryBonus(prev, ch rune) int {
	if ch == '/' {
		return 0
	}
	if !unicode.IsLetter(ch) && !unicode.IsDigit(ch) {
		return 8
	}
	if prev == '/' {
		return 9
	}
	if !unicode.IsLetter(prev) && !unicode.IsDigit(prev) {
		return 8
	}
	if unicode.IsLower(prev) && unicode.IsUpper(ch) || !unicode.IsDigit(prev) && unicode.IsDigit(ch) {
		return 5
	}
	return 0
}

type scoredChar struct{ score, pos, bonus, trace int }
type state struct{ last, best scoredChar }
type link struct{ column, previous int }
type scorer struct {
	rows  []state
	trace []link
}

// For each prefix, keep both the most recent ending (it can continue a
// consecutive run) and the best ending after accounting for a gap. Only
// finalists need predecessor links for highlighting.
func (s *scorer) match(a *atom, text string, positions *[]int) int {
	if !a.possible(text) {
		return -1
	}
	n := len(a.needle)
	s.rows = slices.Grow(s.rows[:0], n)[:n]
	clear(s.rows)
	s.trace = s.trace[:0]
	prev, col, pos, reached := '/', 0, 0, 0
	best := scoredChar{score: -1}
	for offset, raw := range text {
		ch := a.char(raw)
		bonus := -1
		for j := min(reached, n-1); j >= 0; j-- {
			if ch != a.needle[j] || j == 0 && a.prefix && pos != 0 {
				continue
			}
			if bonus < 0 {
				bonus = boundaryBonus(prev, raw)
			}
			cur := scoredChar{score: 16 + 2*bonus, pos: pos, bonus: bonus, trace: -1}
			if j > 0 {
				p := s.rows[j-1]
				consecutive := p.last.pos == pos-1
				if !consecutive && a.contiguous {
					continue
				}
				// The first skipped character costs three points, later ones one.
				cur.score = max(0, p.best.score-(pos-p.best.pos+1)) + 16 + bonus
				cur.trace = p.best.trace
				if consecutive {
					first := p.last.bonus
					if bonus >= 8 {
						first = max(first, bonus)
					}
					score := p.last.score + 16 + max(bonus, first, 4)
					if a.contiguous || score >= cur.score {
						cur.score, cur.bonus, cur.trace = score, first, p.last.trace
					}
				}
			}
			if positions != nil {
				s.trace = append(s.trace, link{col, cur.trace})
				cur.trace = len(s.trace) - 1
			}
			row := &s.rows[j]
			row.last = cur
			if cur.score+pos > row.best.score+row.best.pos {
				row.best = cur
			}
			reached = max(reached, j+1)
			if j == n-1 && cur.score > best.score && (!a.suffix || offset+utf8.RuneLen(raw) == len(text)) {
				best = cur
			}
		}
		prev = raw
		col += utf16.RuneLen(raw)
		pos++
	}
	if positions != nil && best.score >= 0 {
		for i := best.trace; i >= 0; i = s.trace[i].previous {
			*positions = append(*positions, s.trace[i].column)
		}
	}
	return best.score
}

func (s *scorer) score(terms []atom, path string, positions *[]int) int {
	score := 0
	for i := range terms {
		a := &terms[i]
		if a.negative {
			if s.match(a, path, nil) >= 0 {
				return -1
			}
			continue
		}
		n := s.match(a, path, positions)
		if n < 0 {
			return -1
		}
		score += n
	}
	return score
}

type candidate struct {
	path  string
	score int
}

func compare(a, b candidate) int {
	if a.score != b.score {
		return cmp.Compare(b.score, a.score)
	}
	if len(a.path) != len(b.path) {
		return cmp.Compare(len(a.path), len(b.path))
	}
	return strings.Compare(a.path, b.path)
}

// A bounded heap avoids sorting or allocating space for all matching paths.
type ranked []candidate

func (r ranked) Len() int           { return len(r) }
func (r ranked) Less(i, j int) bool { return compare(r[i], r[j]) > 0 }
func (r ranked) Swap(i, j int)      { r[i], r[j] = r[j], r[i] }
func (r *ranked) Push(x any)        { *r = append(*r, x.(candidate)) }
func (r *ranked) Pop() any          { old := *r; *r = old[:len(old)-1]; return old[len(old)-1] }

func rank(ctx context.Context, paths []string, terms []atom, names bool, limit int) ranked {
	var s scorer
	best := make(ranked, 0, min(len(paths), limit))
	for i, path := range paths {
		if i%256 == 0 && ctx.Err() != nil {
			break
		}
		score := s.score(terms, path, nil)
		if score < 0 {
			continue
		}
		if names {
			if slash := strings.LastIndexByte(path, '/'); slash >= 0 {
				score += max(0, s.score(terms, path[slash+1:], nil))
			} else {
				score *= 2
			}
		}
		item := candidate{path, score}
		if len(best) < limit {
			best = append(best, item)
			if len(best) == limit {
				heap.Init(&best)
			}
		} else if compare(item, best[0]) < 0 {
			best[0] = item
			heap.Fix(&best, 0)
		}
	}
	return best
}

func find(ctx context.Context, paths []string, query string, limit int) []fileMatch {
	limit = min(limit, len(paths))
	if limit == 0 {
		return []fileMatch{}
	}
	query = strings.ReplaceAll(strings.TrimSpace(query), `\`, "/")
	if query == "" {
		out := make([]fileMatch, limit)
		for i := range out {
			out[i] = fileMatch{Path: paths[i], Positions: []int{}}
		}
		return out
	}
	terms, names := parsePattern(query), !strings.Contains(query, "/")
	workers := min(runtime.GOMAXPROCS(0), 16, (len(paths)+2047)/2048)
	var best ranked
	if workers == 1 {
		best = rank(ctx, paths, terms, names, limit)
	} else {
		groups := make([]ranked, workers)
		var wg sync.WaitGroup
		for i := range workers {
			wg.Go(func() {
				groups[i] = rank(ctx, paths[len(paths)*i/workers:len(paths)*(i+1)/workers], terms, names, limit)
			})
		}
		wg.Wait()
		best = slices.Concat(groups...)
	}
	slices.SortFunc(best, compare)
	out := make([]fileMatch, min(limit, len(best)))
	var s scorer
	for i := range out {
		item := best[i]
		positions := []int{}
		s.score(terms, item.path, &positions)
		slices.Sort(positions)
		out[i] = fileMatch{item.path, item.score, slices.Compact(positions)}
	}
	return out
}
