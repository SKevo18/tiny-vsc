//go:build unix

package terminal

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

type child struct {
	cmd *exec.Cmd
}

func start(cmd *exec.Cmd, sz size) (*session, error) {
	master, slave, err := pty.Open()
	if err != nil {
		return nil, openError(err)
	}
	defer master.Close()
	defer slave.Close()

	// Register a nonblocking descriptor with Go's poller so Close can interrupt a
	// pending read or paste even if a descendant still holds the slave open.
	fd, err := unix.FcntlInt(master.Fd(), unix.F_DUPFD_CLOEXEC, 0)
	if err != nil {
		return nil, openError(err)
	}
	if err := unix.SetNonblock(fd, true); err != nil {
		unix.Close(fd)
		return nil, openError(err)
	}
	file := os.NewFile(uintptr(fd), master.Name())
	t := &session{input: file, output: file, child: child{cmd: cmd}}
	if err := t.resize(sz); err != nil {
		file.Close()
		return nil, openError(err)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		file.Close()
		return nil, startError(cmd, err)
	}
	return t, nil
}

func (t *session) resize(sz size) error {
	conn, err := t.output.SyscallConn()
	if err != nil {
		return err
	}
	var resizeErr error
	if err := conn.Control(func(fd uintptr) {
		resizeErr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Col: sz.cols, Row: sz.rows})
	}); err != nil {
		return err
	}
	return resizeErr
}

func (t *session) kill() error {
	// Let interactive shells save history before forcing an unresponsive session closed.
	err := t.cmd.Process.Signal(syscall.SIGHUP)
	if err != nil && !errors.Is(err, os.ErrProcessDone) {
		return err
	}
	time.AfterFunc(250*time.Millisecond, func() {
		// The child and master may both have closed during the grace period.
		t.cmd.Process.Kill()
		t.output.Close()
	})
	return nil
}

func (t *session) wait() *uint32 {
	if err := t.cmd.Wait(); err != nil && t.cmd.ProcessState == nil {
		return nil
	}
	code := t.cmd.ProcessState.ExitCode()
	if code < 0 {
		// The terminal protocol reports signal termination as exit code 1.
		code = 1
	}
	return new(uint32(code))
}
