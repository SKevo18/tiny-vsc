package channels

import (
	"context"
	"io"
	"os"
	"os/exec"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/process"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

type spawnParams struct {
	Command string
	Args    []string
	Cwd     string
	Env     map[string]string
}

type child struct {
	cmd            *exec.Cmd
	stdin          io.WriteCloser
	stdout, stderr *os.File
	done           chan struct{}
}

type started struct {
	ID uint32 `json:"id"`
}

type exitEvent struct {
	ID   uint32 `json:"id"`
	Code *int   `json:"code"`
}

func (g *pool) start(opts spawnParams, session *string) (any, error) {
	ctx, p, err := g.open(session)
	if err != nil {
		return nil, err
	}
	if err := p.spawn(ctx, opts, true); err != nil {
		p.finish(ctx, false)
		return nil, err
	}
	return p.serve(ctx, nil), nil
}

func (p *peer) spawn(ctx context.Context, opts spawnParams, stdio bool) error {
	if opts.Command == "" || opts.Cwd == "" {
		return rpc.Fail("invalidParams", "expected command and cwd")
	}
	path := process.Which(opts.Command)
	if path == "" {
		message := opts.Command + " was not found"
		switch p.pool.topic {
		case "lsp":
			message += " on PATH"
		case "exthost":
			message += " on PATH. Install Node.js to run extensions that have no web entry point."
		}
		return rpc.Fail("notInstalled", message)
	}
	cmd := process.Command(ctx, path, opts.Args...)
	cmd.Dir = opts.Cwd
	for key, value := range opts.Env {
		cmd.Env = append(cmd.Env, key+"="+value)
	}
	if p.pool.topic == "dap" {
		configureAdapter(cmd)
	}
	c, err := startChild(cmd, stdio)
	if err != nil {
		return err
	}
	p.child = c
	p.pumps.Go(func() { p.forwardLines(c.stderr) })
	if !stdio {
		p.pumps.Go(func() { p.forwardLines(c.stdout) })
	}
	return nil
}

func startChild(cmd *exec.Cmd, stdio bool) (*child, error) {
	// Own the read ends. Cmd.Wait would close StdoutPipe and StderrPipe before
	// the reader goroutines could drain a fast-exiting child's final messages.
	stdout, out, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer out.Close()
	stderr, errOut, err := os.Pipe()
	if err != nil {
		stdout.Close()
		return nil, err
	}
	defer errOut.Close()
	cmd.Stdout, cmd.Stderr = out, errOut
	c := &child{cmd: cmd, stdout: stdout, stderr: stderr, done: make(chan struct{})}
	if stdio {
		c.stdin, err = cmd.StdinPipe()
		if err != nil {
			c.closeOutput()
			return nil, err
		}
	}
	if err := cmd.Start(); err != nil {
		c.closeOutput()
		return nil, err
	}
	go func() {
		// ProcessState carries both successful and nonzero exit codes.
		_ = cmd.Wait()
		close(c.done)
	}()
	return c, nil
}

func (c *child) closeOutput() {
	c.stdout.Close()
	c.stderr.Close()
}

// A socket carries both directions. A stdio peer uses its child's pipes instead.
func (p *peer) serve(ctx context.Context, socket io.ReadWriteCloser) started {
	var input io.Reader = socket
	var output io.Writer = socket
	var childDone <-chan struct{}
	if socket == nil {
		input, output = p.child.stdout, p.child.stdin
		childDone = p.child.done
	}
	readDone := make(chan struct{})
	p.pumps.Go(func() {
		p.readMessages(input)
		close(readDone)
	})
	p.pumps.Go(func() { p.writeQueue(output) })
	go func() {
		if p.pool.topic == "dap" {
			select {
			case <-ctx.Done():
			case <-childDone:
			case <-readDone:
				// Some adapters close the transport before exiting.
				if p.child != nil {
					select {
					case <-p.child.done:
					case <-ctx.Done():
					case <-time.After(2 * time.Second):
						p.cancel()
					}
				}
			}
		}
		if socket != nil {
			socket.Close()
		}
		p.finish(ctx, true)
	}()
	return started{ID: p.id}
}

func (p *peer) finish(ctx context.Context, notify bool) {
	defer p.pool.running.Done()
	var code *int
	if p.child != nil {
		<-p.child.done
		if status := p.child.cmd.ProcessState; status != nil && status.ExitCode() >= 0 {
			code = new(status.ExitCode())
		}
	}
	p.pool.mu.Lock()
	if ctx.Err() != nil {
		code = nil
	}
	p.stopLocked()
	p.pool.mu.Unlock()

	if p.child != nil {
		// A descendant may have inherited the output descriptors. Bound the
		// drain so an unrelated process can't hold shutdown open indefinitely.
		timer := time.AfterFunc(2*time.Second, p.child.closeOutput)
		defer func() {
			if timer.Stop() {
				p.child.closeOutput()
			}
		}()
	}
	p.pumps.Wait()
	if notify {
		p.pool.emit(p.pool.topic+".exit", exitEvent{p.id, code})
	}
}
