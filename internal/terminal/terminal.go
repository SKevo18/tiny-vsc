// Package terminal manages the integrated terminal's pseudoterminal sessions.
package terminal

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"unicode/utf8"

	"github.com/SKevo18/tiny-vsc/internal/process"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Service owns the shells and their event streams until they exit or the editor closes.
type Service struct {
	integrationDir string
	version        string
	emit           rpc.Emit

	mu       sync.Mutex
	sessions map[uint32]*session // nil after Close
	next     uint32
	streams  sync.WaitGroup
}

type session struct {
	input, output *os.File
	child
}

// New creates a terminal service using the editor's State directory for shell startup files.
func New(paths rpc.Paths, emit rpc.Emit, version string) *Service {
	return &Service{
		integrationDir: filepath.Join(paths.DataDir, "shell-integration"),
		version:        version,
		emit:           emit,
		sessions:       make(map[uint32]*session),
	}
}

// Close stops the shells and waits for their final output and exit events.
func (s *Service) Close() {
	s.mu.Lock()
	sessions := s.sessions
	s.sessions = nil
	s.mu.Unlock()
	for id, t := range sessions {
		if err := t.kill(); err != nil {
			slog.Debug("terminal kill failed", "id", id, "error", err)
		}
	}
	s.streams.Wait()
}

type sizeParams struct {
	Cols *uint16 `json:"cols"`
	Rows *uint16 `json:"rows"`
}

type size struct{ cols, rows uint16 }

func (p sizeParams) size() (size, error) {
	if p.Cols == nil || p.Rows == nil {
		return size{}, rpc.Fail("invalidParams", "terminal cols and rows are required")
	}
	return size{max(*p.Cols, 1), max(*p.Rows, 1)}, nil
}

type spawnParams struct {
	sizeParams
	Cwd              string            `json:"cwd"`
	Shell            string            `json:"shell"`
	Args             []string          `json:"args"`
	Env              map[string]string `json:"env"`
	ShellIntegration bool              `json:"shellIntegration"`
}

type spawned struct {
	ID uint32 `json:"id"`
}

type dataEvent struct {
	ID   uint32 `json:"id"`
	Data string `json:"data"`
}

type exitEvent struct {
	ID   uint32  `json:"id"`
	Code *uint32 `json:"code"`
}

// PTY handles a method in the pty namespace.
func (s *Service) PTY(ctx context.Context, name string, p json.RawMessage) (any, error) {
	switch name {
	case "spawn":
		var req spawnParams
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		return s.spawn(ctx, req)
	case "write", "resize", "kill":
		var req struct {
			sizeParams
			ID   *uint32 `json:"id"`
			Data *string `json:"data"`
		}
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		if req.ID == nil {
			return nil, rpc.Fail("invalidParams", "terminal id is required")
		}
		s.mu.Lock()
		t := s.sessions[*req.ID]
		if name == "kill" {
			delete(s.sessions, *req.ID)
		}
		s.mu.Unlock()

		// A large paste can block on the child. Never hold the session map lock during I/O.
		switch name {
		case "write":
			if req.Data == nil {
				return nil, rpc.Fail("invalidParams", "terminal data is required")
			}
			if t == nil {
				return nil, rpc.Fail("notRunning", "terminal has exited")
			}
			_, err := t.input.WriteString(*req.Data)
			return nil, err
		case "resize":
			sz, err := req.size()
			if err != nil {
				return nil, err
			}
			if t != nil {
				if err := t.resize(sz); err != nil {
					return nil, rpc.Fail("failed", err.Error())
				}
			}
		case "kill":
			if t != nil {
				if err := t.kill(); err != nil {
					return nil, rpc.Fail("io", err.Error())
				}
			}
		}
		return nil, nil
	default:
		return nil, rpc.Unknown(name)
	}
}

func (s *Service) command(p spawnParams) *exec.Cmd {
	env := process.Env()
	if p.Shell == "" && runtime.GOOS != "windows" {
		p.Shell = env["SHELL"]
	}
	if p.Shell == "" {
		p.Shell = process.DefaultShell()
	}
	if p.Args == nil && runtime.GOOS == "darwin" {
		p.Args = []string{"-l"}
	}
	var integrationEnv []string
	if p.ShellIntegration {
		zdotdir, ok := p.Env["ZDOTDIR"]
		if !ok {
			zdotdir, ok = env["ZDOTDIR"]
		}
		var userDir *string
		if ok {
			userDir = &zdotdir
		}
		p.Args, integrationEnv = inject(s.integrationDir, p.Shell, p.Args, userDir)
	}

	// The shell must outlive the spawn RPC.
	cmd := process.Command(context.Background(), p.Shell, p.Args...)
	if p.Cwd != "" {
		if info, err := os.Stat(p.Cwd); err == nil && info.IsDir() {
			cmd.Dir = p.Cwd
		}
	}
	if cmd.Dir == "" {
		if home, err := os.UserHomeDir(); err == nil {
			cmd.Dir = home
		}
	}
	cmd.Env = append(cmd.Env, "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=tiny-vsc", "TERM_PROGRAM_VERSION="+s.version)
	if _, ok := env["LANG"]; !ok && runtime.GOOS != "windows" {
		cmd.Env = append(cmd.Env, "LANG=en_US.UTF-8")
	}
	for key, value := range p.Env {
		cmd.Env = append(cmd.Env, key+"="+value)
	}
	// zsh's injected startup files restore the user's own ZDOTDIR.
	cmd.Env = append(cmd.Env, integrationEnv...)
	return cmd
}

func (s *Service) spawn(ctx context.Context, p spawnParams) (any, error) {
	sz, err := p.size()
	if err != nil {
		return nil, err
	}
	cmd := s.command(p)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sessions == nil {
		return nil, rpc.Fail("notRunning", "terminal service has closed")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t, err := start(cmd, sz)
	if err != nil {
		return nil, err
	}
	s.next++
	id := s.next
	s.sessions[id] = t
	s.streams.Go(func() {
		// ConPTY can emit a final frame while closing. Drain concurrently with wait,
		// and publish the exit only after all of the terminal's data events.
		var output sync.WaitGroup
		output.Go(func() {
			defer t.output.Close()
			stream(t.output, id, s.emit)
		})
		code := t.wait()
		output.Wait()
		s.mu.Lock()
		delete(s.sessions, id)
		s.mu.Unlock()
		s.emit("pty.exit", exitEvent{id, code})
	})
	return spawned{id}, nil
}

func openError(err error) error {
	return rpc.Fail("failed", "cannot open a terminal: "+err.Error())
}

func startError(cmd *exec.Cmd, err error) error {
	return rpc.Fail("failed", fmt.Sprintf("cannot start %s: %v", cmd.Args[0], err))
}

func stream(r io.Reader, id uint32, emit rpc.Emit) {
	buf := make([]byte, 64*1024)
	pending := 0
	for {
		n, err := r.Read(buf[pending:])
		data := buf[:pending+n]
		if ready := completeUTF8Prefix(data); ready != 0 {
			text := string(data[:ready])
			if !utf8.ValidString(text) {
				text = string([]rune(text))
			}
			emit("pty.data", dataEvent{id, text})
			pending = copy(buf, data[ready:])
		} else {
			pending = len(data)
		}
		if err != nil {
			return
		}
	}
}

// Only the last UTFMax-1 bytes can start a character split across reads.
func completeUTF8Prefix(data []byte) int {
	for i := len(data) - 1; i >= max(0, len(data)-utf8.UTFMax+1); i-- {
		if utf8.RuneStart(data[i]) {
			if !utf8.FullRune(data[i:]) {
				return i
			}
			break
		}
	}
	return len(data)
}
