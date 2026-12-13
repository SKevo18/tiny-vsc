package git

import (
	"context"
	"strings"
)

type blameCommit struct {
	Hash        string `json:"hash"`
	Author      string `json:"author"`
	Email       string `json:"email"`
	Time        int64  `json:"time"`
	Summary     string `json:"summary"`
	Uncommitted bool   `json:"uncommitted"`
}

type fileBlame struct {
	Commits []blameCommit `json:"commits"`
	Lines   []int         `json:"lines"`
}

func blame(ctx context.Context, repo, path string, content, rev *string) (fileBlame, error) {
	args := []string{"blame", "--porcelain"}
	if content != nil {
		args = append(args, "--contents", "-")
	} else if rev != nil {
		args = append(args, *rev)
	}
	args = append(args, "--", path)
	out, err := run(ctx, repo, args, content)
	if err != nil {
		return fileBlame{}, err
	}
	return parseBlame(out), nil
}

func parseBlame(text string) fileBlame {
	result := fileBlame{Commits: []blameCommit{}, Lines: []int{}}
	byHash := make(map[string]int)
	var index, finalLine int
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.HasPrefix(line, "\t") {
			if finalLine > 0 {
				for len(result.Lines) < finalLine {
					result.Lines = append(result.Lines, 0)
				}
				result.Lines[finalLine-1] = index
				finalLine = 0
			}
			continue
		}
		key, value, _ := strings.Cut(line, " ")
		if finalLine == 0 {
			_, rest, ok := strings.Cut(value, " ")
			if len(key) < 40 || !ok {
				continue
			}
			lineNumber, _, _ := strings.Cut(rest, " ")
			finalLine = max(1, int(count(lineNumber)))
			index, ok = byHash[key]
			if !ok {
				index = len(result.Commits)
				byHash[key] = index
				result.Commits = append(result.Commits, blameCommit{Hash: key, Uncommitted: strings.Trim(key, "0") == ""})
			}
			continue
		}
		c := &result.Commits[index]
		switch key {
		case "author":
			c.Author = value
		case "author-mail":
			c.Email = strings.TrimRight(strings.TrimLeft(value, "<"), ">")
		case "author-time":
			c.Time = timestamp(value)
		case "summary":
			c.Summary = value
		}
	}
	return result
}
