package workspace

import (
	"bytes"
	"regexp"
	"regexp/syntax"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

type textMatcher struct {
	re                 *regexp.Regexp
	literal            []byte
	fold, regex, whole bool
}

func compileQuery(q textQuery, replace bool) (*textMatcher, error) {
	pattern := *q.Pattern
	m := &textMatcher{fold: !q.CaseSensitive, regex: q.IsRegex, whole: q.WholeWord}
	if q.IsRegex {
		pattern = unicodeClasses(pattern)
	} else {
		if !replace && pattern != "" && (!m.fold || ascii(pattern)) {
			if m.fold {
				m.literal = []byte(strings.ToLower(pattern))
			} else {
				m.literal = []byte(pattern)
			}
		}
		pattern = regexp.QuoteMeta(pattern)
	}
	if !replace && strings.ContainsAny(pattern, "\n\\") {
		tree, err := syntax.Parse(pattern, syntax.Perl)
		if err != nil {
			return nil, rpc.Fail("invalidPattern", err.Error())
		}
		if literalNewline(tree) {
			return nil, rpc.Fail("invalidPattern", `the literal "\n" is not allowed in a line search`)
		}
	}
	if m.fold {
		pattern = "(?i)" + pattern
	}
	if replace {
		pattern = "(?m)" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, rpc.Fail("invalidPattern", err.Error())
	}
	m.re = re
	return m, nil
}

func literalNewline(re *syntax.Regexp) bool {
	if re.Op == syntax.OpLiteral && slices.Contains(re.Rune, '\n') {
		return true
	}
	for _, child := range re.Sub {
		if literalNewline(child) {
			return true
		}
	}
	return false
}

func ascii(s string) bool {
	for i := range len(s) {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

// Go's Perl shorthand classes are ASCII. Search patterns use Unicode classes.
func unicodeClasses(pattern string) string {
	if !strings.Contains(pattern, `\`) {
		return pattern
	}
	var b strings.Builder
	inClass := false
	for i := 0; i < len(pattern); i++ {
		c := pattern[i]
		if c == '[' {
			inClass = true
		}
		if c == ']' {
			inClass = false
		}
		if c != '\\' || i+1 == len(pattern) {
			b.WriteByte(c)
			continue
		}
		i++
		code := pattern[i]
		var content string
		switch code {
		case 'w', 'W':
			content = `\pL\pM\p{Nd}\p{Pc}\x{200C}\x{200D}`
		case 's', 'S':
			content = `\t-\r\x{85}\pZ`
		case 'd':
			b.WriteString(`\p{Nd}`)
			continue
		case 'D':
			b.WriteString(`\P{Nd}`)
			continue
		default:
			b.WriteString(pattern[i-1 : i+1])
			continue
		}
		neg := code == 'W' || code == 'S'
		if inClass && neg {
			b.WriteString(pattern[i-1 : i+1])
			continue
		}
		if !inClass {
			b.WriteByte('[')
			if neg {
				b.WriteByte('^')
			}
		}
		b.WriteString(content)
		if !inClass {
			b.WriteByte(']')
		}
	}
	return b.String()
}

func word(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) || unicode.In(r, unicode.Pc) || r == 0x200c || r == 0x200d
}

func isolated(line []byte, start, end int) bool {
	before, _ := utf8.DecodeLastRune(line[:start])
	after, _ := utf8.DecodeRune(line[end:])
	return !word(before) && !word(after)
}

// Literal searches dominate as the user types. Use the byte search fast path
// for ASCII and fall back to Unicode regexp folding when offsets can change.
func (m *textMatcher) ranges(line []byte, hits [][2]int, scratch *[]byte) [][2]int {
	if m.literal != nil {
		data := line
		if m.fold {
			data = slices.Grow((*scratch)[:0], len(line))[:len(line)]
			*scratch = data
			for i, c := range line {
				if c >= utf8.RuneSelf {
					return m.regexRanges(line, hits)
				}
				if c >= 'A' && c <= 'Z' {
					c += 'a' - 'A'
				}
				data[i] = c
			}
		}
		for pos := 0; len(hits) < perLineMax; {
			i := bytes.Index(data[pos:], m.literal)
			if i < 0 {
				break
			}
			start := pos + i
			pos = start + len(m.literal)
			if !m.whole || isolated(line, start, pos) {
				hits = append(hits, [2]int{start, pos})
			}
		}
		return hits
	}
	return m.regexRanges(line, hits)
}

func (m *textMatcher) regexRanges(line []byte, hits [][2]int) [][2]int {
	limit := perLineMax
	if m.whole {
		limit = -1
	}
	for _, loc := range m.re.FindAllIndex(line, limit) {
		if m.whole && !isolated(line, loc[0], loc[1]) {
			continue
		}
		hits = append(hits, [2]int{loc[0], loc[1]})
		if len(hits) == perLineMax {
			break
		}
	}
	return hits
}
