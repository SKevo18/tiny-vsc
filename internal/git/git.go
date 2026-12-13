// Package git provides the editor's Git CLI and authenticated GitHub services.
package git

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/SKevo18/tiny-vsc/internal/files"
	"github.com/SKevo18/tiny-vsc/internal/process"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Service uses the same Git configuration, hooks and credential helpers as the terminal.
type Service struct {
	github githubClient
}

// New creates a service with an in-memory GitHub session.
func New(version string) *Service {
	return &Service{github: newGitHubClient(version)}
}

type gitParams struct {
	Repo       string            `json:"repo"`
	Args       []string          `json:"args"`
	Stdin      *string           `json:"stdin"`
	Env        map[string]string `json:"env"`
	Ignored    bool              `json:"ignored"`
	Rev        *string           `json:"rev"`
	Path       *string           `json:"path"`
	Content    *string           `json:"content"`
	Since      string            `json:"since"`
	MaxCommits uint              `json:"maxCommits"`
	logOptions
}

type gitOutput struct {
	Code   int    `json:"code"`
	Stdout string `json:"stdout"`
	Stderr string `json:"stderr"`
}

type showResult struct {
	Exists  bool   `json:"exists"`
	Binary  bool   `json:"binary"`
	Content string `json:"content"`
}

// Git dispatches a git.* request.
func (s *Service) Git(ctx context.Context, name string, p json.RawMessage) (any, error) {
	switch name {
	case "repos":
		var q struct {
			Root  string `json:"root"`
			Depth uint   `json:"depth"`
		}
		q.Depth = 3
		if err := rpc.Decode(p, &q); err != nil {
			return nil, err
		}
		if q.Root == "" {
			return nil, rpc.Fail("invalidParams", "root is required")
		}
		return repositories(ctx, q.Root, q.Depth)
	case "exec", "status", "log", "blame", "stats", "languages", "show", "showBytes":
	default:
		return nil, rpc.Unknown(name)
	}
	q := gitParams{MaxCommits: 50_000, logOptions: logOptions{Limit: 500}}
	if err := rpc.Decode(p, &q); err != nil {
		return nil, err
	}
	if q.Repo == "" {
		return nil, rpc.Fail("invalidParams", "repo is required")
	}
	switch name {
	case "exec":
		if q.Args == nil {
			return nil, rpc.Fail("invalidParams", "args is required")
		}
		var stdout strings.Builder
		code, stderr, err := invoke(ctx, q.Repo, q.Args, q.Stdin, q.Env, false, &stdout)
		return gitOutput{code, stdout.String(), stderr}, err
	case "status":
		return status(ctx, q.Repo, q.Ignored)
	case "log":
		return history(ctx, q.Repo, &q.logOptions, q.Path)
	case "blame":
		if q.Path == nil {
			return nil, rpc.Fail("invalidParams", "path is required")
		}
		return blame(ctx, q.Repo, *q.Path, q.Content, q.Rev)
	case "stats":
		rev := "HEAD"
		if q.Rev != nil {
			rev = *q.Rev
		}
		return stats(ctx, q.Repo, rev, q.Since, q.MaxCommits)
	case "languages":
		return languages(ctx, q.Repo)
	case "show", "showBytes":
		if q.Rev == nil || q.Path == nil {
			return nil, rpc.Fail("invalidParams", "rev and path are required")
		}
		return show(ctx, q.Repo, *q.Rev, *q.Path, name == "showBytes")
	}
	return nil, rpc.Unknown(name)
}

// invoke preserves non-zero exit codes for git.exec and missing objects for git.show.
func invoke(ctx context.Context, repo string, args []string, stdin *string, env map[string]string, readOnly bool, stdout io.Writer) (int, string, error) {
	cmd := process.Command(ctx, "git", "-c", "core.quotepath=false", "-c", "color.ui=false")
	cmd.Args = append(cmd.Args, args...)
	cmd.Dir = repo
	cmd.Env = append(cmd.Env, "GIT_TERMINAL_PROMPT=0")
	for k, v := range env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	if readOnly {
		// An index refresh would fire the watcher and trigger another status request.
		cmd.Env = append(cmd.Env, "GIT_OPTIONAL_LOCKS=0")
	}
	if stdin != nil {
		cmd.Stdin = strings.NewReader(*stdin)
	}
	var stderr strings.Builder
	cmd.Stdout, cmd.Stderr = stdout, &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return -1, "", ctx.Err()
		}
		if exit, ok := errors.AsType[*exec.ExitError](err); ok {
			return exit.ExitCode(), stderr.String(), nil
		}
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
			return -1, "", rpc.Fail("gitNotFound", "git is not installed or not on PATH")
		}
		return -1, "", err
	}
	return 0, stderr.String(), nil
}

func run(ctx context.Context, repo string, args []string, stdin *string) (string, error) {
	var stdout strings.Builder
	code, stderr, err := invoke(ctx, repo, args, stdin, nil, true, &stdout)
	if err != nil {
		return "", err
	}
	if code != 0 {
		message := strings.TrimSpace(stderr)
		if message == "" {
			message = "git " + strings.Join(args, " ") + " failed"
		}
		return "", rpc.Fail("git", message)
	}
	return stdout.String(), nil
}

// The metadata lookup runs alongside the larger status or history operation.
func runPair(ctx context.Context, repo string, args, metadata []string) (out, meta string, err, metaErr error) {
	var wg sync.WaitGroup
	wg.Go(func() { meta, metaErr = run(ctx, repo, metadata, nil) })
	out, err = run(ctx, repo, args, nil)
	wg.Wait()
	return out, meta, err, metaErr
}

func show(ctx context.Context, repo, rev, path string, raw bool) (any, error) {
	var stdout bytes.Buffer
	code, _, err := invoke(ctx, repo, []string{"show", rev + ":" + path}, nil, nil, true, &stdout)
	if err != nil {
		return nil, err
	}
	if raw {
		if code != 0 {
			return nil, nil
		}
		return base64.StdEncoding.EncodeToString(stdout.Bytes()), nil
	}
	if code != 0 {
		return showResult{}, nil
	}
	content, _, _, binary := files.Decode(stdout.Bytes())
	return showResult{true, binary, content}, nil
}

func repositories(ctx context.Context, root string, depth uint) ([]string, error) {
	found := make(map[string]struct{})
	if out, err := run(ctx, root, []string{"rev-parse", "--show-toplevel"}, nil); err == nil {
		if top := strings.TrimSpace(out); top != "" {
			found[filepath.FromSlash(top)] = struct{}{}
		}
	}
	var walk func(string, uint)
	walk = func(dir string, remaining uint) {
		if ctx.Err() != nil {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return // Unreadable subdirectories do not prevent discovering sibling repos.
		}
		for _, entry := range entries {
			switch entry.Name() {
			case ".git": // A file for worktrees, a directory for ordinary clones.
				found[filepath.FromSlash(dir)] = struct{}{}
			case "node_modules", "target", "vendor", ".venv", "venv", "dist", "build":
				continue
			default:
				if remaining > 0 && entry.IsDir() {
					walk(filepath.Join(dir, entry.Name()), remaining-1)
				}
			}
		}
	}
	walk(root, depth)
	if len(found) == 0 {
		return []string{}, ctx.Err()
	}
	return slices.Sorted(maps.Keys(found)), ctx.Err()
}
