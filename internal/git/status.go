package git

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const maxStatusFiles = 20_000

type branchStatus struct {
	Head     *string `json:"head"`
	OID      *string `json:"oid"`
	Upstream *string `json:"upstream"`
	Ahead    uint32  `json:"ahead"`
	Behind   uint32  `json:"behind"`
	Detached bool    `json:"detached"`
}

type fileStatus struct {
	Path      string  `json:"path"`
	OrigPath  *string `json:"origPath"`
	Index     string  `json:"index"`
	Worktree  string  `json:"worktree"`
	Conflict  bool    `json:"conflict"`
	Untracked bool    `json:"untracked"`
	Ignored   bool    `json:"ignored"`
	Submodule bool    `json:"submodule"`
}

type repoStatus struct {
	Branch     branchStatus `json:"branch"`
	Files      []fileStatus `json:"files"`
	Truncated  bool         `json:"truncated"`
	StashCount uint32       `json:"stashCount"`
	State      *string      `json:"state"`
	GitDir     string       `json:"gitDir"`
}

func status(ctx context.Context, repo string, ignored bool) (repoStatus, error) {
	args := []string{"status", "--porcelain=v2", "-z", "--branch", "--show-stash", "--untracked-files=all"}
	if ignored {
		args = append(args, "--ignored=matching")
	}
	out, dir, err, dirErr := runPair(ctx, repo, args, []string{"rev-parse", "--absolute-git-dir"})
	if err != nil {
		return repoStatus{}, err
	}
	if dirErr != nil {
		return repoStatus{}, dirErr
	}
	result := parseStatus(out)
	result.GitDir = strings.TrimSpace(dir)
	result.State = repoState(result.GitDir)
	return result, nil
}

func repoState(dir string) *string {
	for _, marker := range [...]struct{ path, state string }{
		{"rebase-merge", "rebasing"}, {"rebase-apply", "rebasing"},
		{"MERGE_HEAD", "merging"}, {"CHERRY_PICK_HEAD", "cherryPicking"},
		{"REVERT_HEAD", "reverting"}, {"BISECT_LOG", "bisecting"},
	} {
		if _, err := os.Stat(filepath.Join(dir, marker.path)); err == nil {
			return &marker.state
		}
	}
	return nil
}

func parseStatus(text string) repoStatus {
	result := repoStatus{Files: []fileStatus{}}
	for text != "" {
		var record string
		record, text, _ = strings.Cut(text, "\x00")
		if header, ok := strings.CutPrefix(record, "# "); ok {
			result.header(header)
			continue
		}
		if len(record) < 2 || record[1] != ' ' {
			continue
		}
		if len(result.Files) == maxStatusFiles {
			result.Truncated = true
			break
		}
		var file fileStatus
		switch record[0] {
		case '?', '!':
			file.Path = record[2:]
			file.Index, file.Worktree = record[:1], record[:1]
			file.Untracked, file.Ignored = record[0] == '?', record[0] == '!'
		case '1', '2', 'u':
			// The fixed-width prefix is followed by a verbatim path, including any spaces.
			xy, rest, _ := strings.Cut(record[2:], " ")
			sub, rest, _ := strings.Cut(rest, " ")
			fields := 5 // three modes and two hashes
			switch record[0] {
			case '2':
				fields++ // Skip the similarity score. The original path is a separate record.
				orig, tail, _ := strings.Cut(text, "\x00")
				file.OrigPath, text = &orig, tail
			case 'u':
				fields = 7 // four modes and three stage hashes
				file.Conflict = true
			}
			for range fields {
				_, rest, _ = strings.Cut(rest, " ")
			}
			if len(xy) != 2 || rest == "" {
				continue
			}
			file.Index, file.Worktree = xy[:1], xy[1:]
			file.Submodule = strings.HasPrefix(sub, "S")
			file.Path = rest
		default:
			continue
		}
		result.Files = append(result.Files, file)
	}
	return result
}

func (s *repoStatus) header(header string) {
	key, value, _ := strings.Cut(header, " ")
	switch key {
	case "branch.oid":
		if value != "(initial)" {
			s.Branch.OID = &value
		}
	case "branch.head":
		s.Branch.Detached = value == "(detached)"
		if !s.Branch.Detached {
			s.Branch.Head = &value
		}
	case "branch.upstream":
		s.Branch.Upstream = &value
	case "branch.ab":
		for part := range strings.FieldsSeq(value) {
			switch part[0] {
			case '+':
				s.Branch.Ahead = count(part[1:])
			case '-':
				s.Branch.Behind = count(part[1:])
			}
		}
	case "stash":
		s.StashCount = count(value)
	}
}

func count(s string) uint32 {
	n, err := strconv.ParseUint(s, 10, 32)
	if err != nil {
		return 0
	}
	return uint32(n)
}
