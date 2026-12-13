package files

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func hardLinks(os.FileInfo) uint64 { return 0 }

func renameNew(from, to string) error {
	src, err := windows.UTF16PtrFromString(from)
	if err != nil {
		return err
	}
	dst, err := windows.UTF16PtrFromString(to)
	if err != nil {
		return err
	}
	if err := windows.MoveFileEx(src, dst, 0); err != nil {
		return &os.PathError{Op: "rename", Path: to, Err: err}
	}
	return nil
}

func reveal(_ context.Context, path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	args, err := windows.UTF16PtrFromString(`/select,"` + abs + `"`)
	if err != nil {
		return err
	}
	explorer, err := windows.UTF16PtrFromString("explorer.exe")
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, nil, explorer, args, nil, windows.SW_SHOWNORMAL)
}

func openExternal(_ context.Context, target string) error {
	file, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, nil, file, nil, nil, windows.SW_SHOWNORMAL)
}

var fileOperation = windows.NewLazySystemDLL("shell32.dll").NewProc("SHFileOperationW")

func trash(_ context.Context, path string) error {
	// SHFileOperationW expects a double-NUL-terminated list and expands wildcards.
	if strings.ContainsAny(path, "*?") {
		return os.ErrInvalid
	}
	name, err := windows.UTF16FromString(path)
	if err != nil {
		return err
	}
	name = append(name, 0)
	const (
		foDelete           = 0x0003
		fofSilent          = 0x0004
		fofNoConfirmation  = 0x0010
		fofAllowUndo       = 0x0040
		fofNoErrorUI       = 0x0400
		fofWantNukeWarning = 0x4000
	)
	// SHFILEOPSTRUCTW, with platform-sized pointer alignment.
	op := struct {
		window    windows.Handle
		operation uint32
		from, to  *uint16
		flags     uint16
		aborted   int32
		mappings  windows.Handle
		title     *uint16
	}{operation: foDelete, from: &name[0], flags: fofAllowUndo | fofSilent | fofNoConfirmation | fofNoErrorUI | fofWantNukeWarning}
	result, _, _ := fileOperation.Call(uintptr(unsafe.Pointer(&op)))
	if result != 0 || op.aborted != 0 {
		return fmt.Errorf("recycle bin operation failed (code %d)", result)
	}
	return nil
}
