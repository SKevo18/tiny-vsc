package terminal

import (
	"os"
	"os/exec"
	"slices"
	"sync"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32            = windows.NewLazySystemDLL("kernel32.dll")
	createPseudoConsole = kernel32.NewProc("CreatePseudoConsole")
	updateAttribute     = kernel32.NewProc("UpdateProcThreadAttribute")
)

type child struct {
	mu      sync.Mutex
	console windows.Handle
	process windows.Handle
}

func (sz size) coord() windows.Coord {
	return windows.Coord{X: int16(sz.cols), Y: int16(sz.rows)}
}

func start(cmd *exec.Cmd, sz size) (*session, error) {
	if err := createPseudoConsole.Find(); err != nil {
		return nil, openError(err)
	}
	if cmd.Err != nil {
		return nil, startError(cmd, cmd.Err)
	}

	// ConPTY requires synchronous handles. Release our copies of its pipe ends
	// after CreateProcess so the reader gets EOF after the console's last frame.
	var inputRead, inputWrite, outputRead, outputWrite windows.Handle
	if err := windows.CreatePipe(&inputRead, &inputWrite, nil, 0); err != nil {
		return nil, openError(err)
	}
	defer windows.CloseHandle(inputRead)
	if err := windows.CreatePipe(&outputRead, &outputWrite, nil, 0); err != nil {
		windows.CloseHandle(inputWrite)
		return nil, openError(err)
	}
	defer windows.CloseHandle(outputWrite)
	var console windows.Handle
	if err := windows.CreatePseudoConsole(sz.coord(), inputRead, outputWrite, 0, &console); err != nil {
		windows.CloseHandle(inputWrite)
		windows.CloseHandle(outputRead)
		return nil, openError(err)
	}
	proc, err := startConsoleProcess(cmd, console)
	if err != nil {
		windows.CloseHandle(inputWrite)
		windows.CloseHandle(outputRead)
		windows.ClosePseudoConsole(console)
		return nil, startError(cmd, err)
	}
	return &session{
		input:  os.NewFile(uintptr(inputWrite), "conpty-input"),
		output: os.NewFile(uintptr(outputRead), "conpty-output"),
		child:  child{console: console, process: proc},
	}, nil
}

func startConsoleProcess(cmd *exec.Cmd, console windows.Handle) (windows.Handle, error) {
	command, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(cmd.Args))
	if err != nil {
		return 0, err
	}
	var dir *uint16
	if cmd.Dir != "" {
		dir, err = windows.UTF16PtrFromString(cmd.Dir)
		if err != nil {
			return 0, err
		}
	}
	attrs, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return 0, err
	}
	defer attrs.Delete()
	// This attribute takes the console handle by value, unlike attributes that
	// take a pointer to a Go buffer via ProcThreadAttributeListContainer.Update.
	ok, _, err := updateAttribute.Call(uintptr(unsafe.Pointer(attrs.List())), 0,
		windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, uintptr(console), unsafe.Sizeof(console), 0, 0)
	if ok == 0 {
		return 0, err
	}
	startup := windows.StartupInfoEx{ProcThreadAttributeList: attrs.List()}
	startup.Cb = uint32(unsafe.Sizeof(startup))
	// Explicit null handles let ConPTY attach its own streams even when the
	// editor's standard handles are redirected to files or pipes.
	startup.Flags = windows.STARTF_USESTDHANDLES
	env := cmd.Environ() // Keep only the final value of each case-insensitive key.
	slices.Sort(env)
	var block []uint16
	for _, entry := range env {
		for _, r := range entry {
			block = utf16.AppendRune(block, r)
		}
		block = append(block, 0)
	}
	block = append(block, 0)
	var info windows.ProcessInformation
	const flags = windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT
	if err := windows.CreateProcess(nil, command, nil, nil, false, flags, &block[0], dir, &startup.StartupInfo, &info); err != nil {
		return 0, err
	}
	windows.CloseHandle(info.Thread)
	return info.Process, nil
}

func (t *session) resize(sz size) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.process == 0 {
		return nil
	}
	return windows.ResizePseudoConsole(t.console, sz.coord())
}

func (t *session) kill() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.process == 0 {
		return nil
	}
	return windows.TerminateProcess(t.process, 127)
}

func (t *session) wait() *uint32 {
	var code uint32
	_, err := windows.WaitForSingleObject(t.process, windows.INFINITE)
	if err == nil {
		err = windows.GetExitCodeProcess(t.process, &code)
	}
	t.mu.Lock()
	windows.CloseHandle(t.process)
	t.process = 0
	t.mu.Unlock()
	// Before Windows 11 24H2 this can block until the output pipe drains.
	windows.ClosePseudoConsole(t.console)
	t.input.Close()
	if err != nil {
		return nil
	}
	return &code
}
