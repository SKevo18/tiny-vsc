package main

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/mac"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

type windowState struct {
	root                      string
	startupCommand            string
	pending                   []string
	bells                     map[uint32]bool
	ready, closing, confirmed bool
}

type startup struct {
	Label       string `json:"label"`
	Folder      string `json:"folder,omitempty"`
	OpenFiles   bool   `json:"openFiles"`
	WebviewBase string `json:"webviewBase"`
}

func (e *Editor) createWindow(folder string, files []string, command string) {
	label := "main"
	if e.next != 0 {
		label = "window-" + strconv.Itoa(e.next)
	}
	e.next++
	init, _ := json.Marshal(startup{label, folder, len(files) > 0, e.webviewBase})
	// The fragment never travels to the asset server or in a Referer header.
	startURL := "/#tiny-vsc=" + strings.ReplaceAll(url.QueryEscape(string(init)), "+", "%20")
	root := canonical(folder)
	e.mu.Lock()
	e.windows[label] = &windowState{root: root, startupCommand: command, pending: files, bells: make(map[uint32]bool)}
	opts := e.appearance.options(label)
	e.mu.Unlock()
	opts.Name, opts.Title, opts.URL = label, "Tiny VSC", startURL
	opts.MinWidth, opts.MinHeight = 640, 400
	opts.DefaultContextMenuDisabled = true
	opts.EnableFileDrop = true
	opts.Frameless = runtime.GOOS != "darwin"
	opts.Mac.TitleBar = application.MacTitleBarHidden
	win := e.app.Window.NewWithOptions(opts)
	win.OnWindowEvent(events.Common.WindowFilesDropped, func(ev *application.WindowEvent) {
		ctx := ev.Context()
		if target := ctx.DropTargetDetails(); target != nil {
			send(win, "files-dropped", struct {
				Target string   `json:"target"`
				Paths  []string `json:"paths"`
			}{target.Attributes["data-file-drop-target"], ctx.DroppedFiles()})
		}
	})
	win.RegisterHook(events.Common.WindowClosing, func(ev *application.WindowEvent) { e.beforeClose(win, ev) })
	win.OnWindowEvent(events.Common.WindowFocus, func(*application.WindowEvent) { e.clearBells(label) })
}

func canonical(path string) string {
	if path == "" {
		return ""
	}
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return filepath.Clean(path)
}

// The closest enclosing workspace wins. A shared string prefix isn't a directory boundary.
func innermost(windows map[string]*windowState, file string) string {
	label, longest := "", 0
	for name, w := range windows {
		if len(w.root) <= longest {
			continue
		}
		rel, err := filepath.Rel(w.root, file)
		if err == nil && filepath.IsLocal(rel) {
			label, longest = name, len(w.root)
		}
	}
	return label
}

func (e *Editor) start() {
	e.openMu.Lock()
	defer e.openMu.Unlock()
	e.started = true
	if len(e.launch) == 0 {
		e.createWindow("", nil, "")
	} else {
		e.route(e.launch)
	}
	e.launch = nil
}

func (e *Editor) openPaths(paths []string) {
	e.openMu.Lock()
	defer e.openMu.Unlock()
	if !e.started {
		e.launch = append(e.launch, paths...)
		return
	}
	e.route(paths)
}

func (e *Editor) route(paths []string) {
	var files []string
	for _, path := range paths {
		if path == "" {
			continue
		}
		abs, err := filepath.Abs(path)
		if err != nil {
			abs = path
		}
		if info, err := os.Stat(abs); err == nil && info.IsDir() {
			e.openFolder(abs)
		} else {
			files = append(files, abs)
		}
	}
	if len(files) == 0 {
		return
	}
	fallback := ""
	if win := e.focused(); win != nil {
		fallback = win.Name()
	}
	targets := make(map[string][]string)
	for _, file := range files {
		path := canonical(file)
		e.mu.Lock()
		label := innermost(e.windows, path)
		e.mu.Unlock()
		if label == "" {
			label = fallback
		}
		targets[label] = append(targets[label], file)
	}
	for label, paths := range targets {
		win, ok := e.app.Window.GetByName(label)
		e.mu.Lock()
		state := e.windows[label]
		if ok && state != nil {
			state.pending = append(state.pending, paths...)
		}
		e.mu.Unlock()
		if !ok || state == nil {
			e.createWindow("", paths, "")
			continue
		}
		send(win, "open-files", nil)
		bringForward(win)
	}
}

func (e *Editor) openWindow(folder string) {
	e.openMu.Lock()
	defer e.openMu.Unlock()
	e.openFolder(folder)
}

func (e *Editor) openFolder(folder string) {
	if folder == "" || !e.focusFolder(folder, "") {
		e.createWindow(folder, nil, "")
	}
}

func (e *Editor) focusFolder(folder, except string) bool {
	root := canonical(folder)
	e.mu.Lock()
	label := ""
	for name, state := range e.windows {
		if name != except && state.root == root && root != "" {
			label = name
			break
		}
	}
	e.mu.Unlock()
	if win, ok := e.app.Window.GetByName(label); ok {
		bringForward(win)
		return true
	}
	return false
}

func bringForward(win application.Window) {
	if win.IsMinimised() {
		win.UnMinimise()
	}
	win.Focus()
}

func (e *Editor) focused() application.Window {
	if win := e.app.Window.Current(); win != nil {
		return win
	}
	if wins := e.app.Window.GetAll(); len(wins) > 0 {
		return wins[0]
	}
	return nil
}

func send(win application.Window, topic string, data any) {
	// EmitEvent sets a sender but broadcasts. Only this window may handle a menu or close request.
	win.DispatchWailsEvent(&application.CustomEvent{Name: topic, Data: data, Sender: win.Name()})
}

type windowParams struct {
	Folder, Root, Color string
	Folders, Files      []recentEntry
	Terminal            uint32
	Paths               []string
	Image               []byte
	Scale               float64
}

func (e *Editor) windowCommand(win application.Window, cmd string, raw json.RawMessage) (any, error) {
	var p windowParams
	if err := rpc.Decode(raw, &p); err != nil {
		return nil, err
	}
	label := win.Name()
	switch cmd {
	case "open_window":
		e.openWindow(p.Folder)
	case "focus_folder_window":
		return e.focusFolder(p.Folder, label), nil
	case "set_window_background":
		return nil, e.background(p.Color)
	case "set_recent_menu":
		e.updateRecent(win, p.Folders, p.Files)
	case "ring_bell":
		if !win.IsFocused() {
			e.ring(label, p.Terminal)
		}
	case "copy_image":
		return nil, mac.CopyImage(p.Image)
	case "start_drag":
		return nil, mac.StartDrag(win, p.Paths, p.Image, p.Scale)
	case "quit_app":
		e.requestQuit()
	case "confirm_close":
		e.confirmClose(win)
	case "set_window_root", "take_open_files", "cancel_quit", "ready", "close_ends_session":
		root := canonical(p.Root)
		e.mu.Lock()
		defer e.mu.Unlock()
		state := e.windows[label]
		if state == nil {
			return nil, rpc.Fail("notFound", "window closed")
		}
		switch cmd {
		case "set_window_root":
			state.root = root
		case "take_open_files":
			files := state.pending
			state.pending = nil
			if files == nil {
				files = []string{}
			}
			return files, nil
		case "ready":
			// Wails shows a new window without activating the app, so one opened from
			// the Dock stays behind other apps. A reload must not take focus again.
			// Focus waits for the event thread, which may be waiting for e.mu.
			if !state.ready {
				go bringForward(win)
			}
			state.ready = true
			command := state.startupCommand
			state.startupCommand = ""
			return command, nil
		case "cancel_quit":
			state.closing = false
			e.quitting = false
		case "close_ends_session":
			return e.endsSession(), nil
		}
	default:
		return nil, rpc.Unknown(cmd)
	}
	return nil, nil
}
