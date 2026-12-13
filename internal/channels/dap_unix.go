//go:build unix

package channels

import (
	"context"
	"io"
	"net"
	"os/exec"
	"syscall"
)

func configureAdapter(cmd *exec.Cmd) {
	// Stop helpers such as dlv's debugserver with the adapter.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); err != nil {
			return cmd.Process.Kill()
		}
		return nil
	}
}

func dialPipe(ctx context.Context, path string) (io.ReadWriteCloser, error) {
	var dialer net.Dialer
	return dialer.DialContext(ctx, "unix", path)
}
