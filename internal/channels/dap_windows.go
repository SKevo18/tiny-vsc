package channels

import (
	"context"
	"io"
	"os"
	"os/exec"

	"golang.org/x/sys/windows"
)

func configureAdapter(cmd *exec.Cmd) {
	// Windows stops the adapter itself, retaining the hidden console flags.
	cmd.Cancel = func() error { return cmd.Process.Kill() }
}

func dialPipe(ctx context.Context, path string) (io.ReadWriteCloser, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	// Overlapped I/O allows concurrent reads and writes and unblocks them on
	// close. The server may identify the client but cannot impersonate it.
	const flags = windows.FILE_FLAG_OVERLAPPED | windows.SECURITY_SQOS_PRESENT | windows.SECURITY_IDENTIFICATION
	h, err := windows.CreateFile(name, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING, flags, 0)
	if err != nil {
		return nil, err
	}
	kind, err := windows.GetFileType(h)
	if err != nil || kind != windows.FILE_TYPE_PIPE {
		windows.CloseHandle(h)
		if err != nil {
			return nil, err
		}
		return nil, os.ErrInvalid
	}
	return os.NewFile(uintptr(h), path), nil
}
