package git

import (
	"context"
	"strconv"
	"strings"
)

type logOptions struct {
	Revs        []string `json:"revs"`
	All         bool     `json:"all"`
	Stash       bool     `json:"stash"`
	Skip        uint     `json:"skip"`
	Limit       uint     `json:"limit"`
	Follow      bool     `json:"follow"`
	Author      string   `json:"author"`
	Grep        string   `json:"grep"`
	FirstParent bool     `json:"firstParent"`
}

type refName struct {
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Current bool   `json:"current,omitempty"`
}

type commit struct {
	Hash       string    `json:"hash"`
	Parents    []string  `json:"parents"`
	Author     string    `json:"author"`
	Email      string    `json:"email"`
	Time       int64     `json:"time"`
	Committer  string    `json:"committer"`
	CommitTime int64     `json:"commitTime"`
	Refs       []refName `json:"refs"`
	Subject    string    `json:"subject"`
}

const logFormat = "--format=%H%x1f%P%x1f%aN%x1f%aE%x1f%at%x1f%cN%x1f%ct%x1f%D%x1f%s%x1e"

func history(ctx context.Context, repo string, opt *logOptions, path *string) ([]commit, error) {
	args := []string{"log", logFormat, "--decorate=full", "--date-order", "--max-count=" + strconv.FormatUint(uint64(opt.Limit), 10)}
	if opt.Skip > 0 {
		args = append(args, "--skip="+strconv.FormatUint(uint64(opt.Skip), 10))
	}
	if opt.Author != "" {
		args = append(args, "--author="+opt.Author)
	}
	if opt.Grep != "" {
		args = append(args, "--regexp-ignore-case", "--grep="+opt.Grep)
	}
	if opt.FirstParent {
		args = append(args, "--first-parent")
	}
	addHead := len(opt.Revs) == 0
	if opt.All {
		args = append(args, "--branches", "--remotes", "--tags")
		if opt.Stash {
			args = append(args, "--glob=refs/stash")
		}
		_, err := run(ctx, repo, []string{"rev-parse", "--verify", "--quiet", "HEAD"}, nil)
		addHead = err == nil
	}
	args = append(args, opt.Revs...)
	if addHead {
		args = append(args, "HEAD")
	}
	if path != nil {
		if opt.Follow {
			args = append(args, "--follow")
		}
		args = append(args, "--", *path)
	}
	out, err := run(ctx, repo, args, nil)
	if err != nil {
		if emptyHistory(err) {
			return []commit{}, nil
		}
		return nil, err
	}
	return parseLog(out), nil
}

func emptyHistory(err error) bool {
	return strings.Contains(err.Error(), "does not have any commits") || strings.Contains(err.Error(), "unknown revision")
}

func parseLog(text string) []commit {
	commits := []commit{}
	for record := range strings.SplitSeq(text, "\x1e") {
		record = strings.TrimLeft(record, "\r\n")
		if record == "" {
			continue
		}
		f := strings.SplitN(record, "\x1f", 9)
		if len(f) != 9 {
			continue
		}
		commits = append(commits, commit{
			Hash: f[0], Parents: strings.Fields(f[1]), Author: f[2], Email: f[3], Time: timestamp(f[4]),
			Committer: f[5], CommitTime: timestamp(f[6]), Refs: parseRefs(f[7]), Subject: f[8],
		})
	}
	return commits
}

func timestamp(s string) int64 {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0
	}
	return n
}

func parseRefs(decoration string) []refName {
	refs := []refName{}
	for item := range strings.SplitSeq(decoration, ", ") {
		target, current := strings.CutPrefix(item, "HEAD -> ")
		if current || item == "HEAD" {
			refs = append(refs, refName{"head", "HEAD", current})
		}
		target = strings.TrimPrefix(target, "tag: ")
		switch {
		case strings.HasPrefix(target, "refs/heads/"):
			refs = append(refs, refName{"branch", strings.TrimPrefix(target, "refs/heads/"), current})
		case strings.HasPrefix(target, "refs/remotes/") && !strings.HasSuffix(target, "/HEAD"):
			refs = append(refs, refName{"remote", strings.TrimPrefix(target, "refs/remotes/"), current})
		case strings.HasPrefix(target, "refs/tags/"):
			refs = append(refs, refName{"tag", strings.TrimPrefix(target, "refs/tags/"), current})
		case target == "refs/stash":
			refs = append(refs, refName{"stash", "stash", current})
		}
	}
	return refs
}
