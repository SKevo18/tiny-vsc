package process

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

type runParams struct {
	Command   string
	Args      []string
	Cwd       string
	Stdin     string
	Env       map[string]string
	TimeoutMS int64
}

type result struct {
	Code     *int   `json:"code"`
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	TimedOut bool   `json:"timedOut"`
}

// Call dispatches one-shot tool requests.
func Call(ctx context.Context, name string, raw json.RawMessage) (any, error) {
	if name == "env" {
		return Env(), nil
	}
	if name != "which" && name != "run" {
		return nil, rpc.Unknown(name)
	}
	p := runParams{TimeoutMS: 30_000}
	if err := rpc.Decode(raw, &p); err != nil {
		return nil, err
	}
	if p.Command == "" || p.TimeoutMS < 0 {
		return nil, rpc.Fail("invalidParams", "expected a command and a nonnegative timeout")
	}
	path := Which(p.Command)
	if name == "which" {
		if path == "" {
			return nil, nil
		}
		return path, nil
	}
	if path == "" {
		return nil, rpc.Fail("notInstalled", p.Command+" was not found on PATH")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(p.TimeoutMS)*time.Millisecond)
	defer cancel()
	cmd := Command(ctx, path, p.Args...)
	cmd.Dir = p.Cwd
	for key, value := range p.Env {
		cmd.Env = append(cmd.Env, key+"="+value)
	}
	if p.Stdin != "" {
		cmd.Stdin = strings.NewReader(p.Stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return result{Stderr: p.Command + " timed out", TimedOut: true}, nil
	}
	if _, exited := errors.AsType[*exec.ExitError](err); err != nil && !exited {
		return nil, err
	}
	out := result{Stdout: stdout.String(), Stderr: stderr.String()}
	if code := cmd.ProcessState.ExitCode(); code >= 0 {
		out.Code = &code
	}
	return out, nil
}
