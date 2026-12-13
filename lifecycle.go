package main

import (
	"runtime"

	"github.com/SKevo18/tiny-vsc/internal/mac"
	"github.com/wailsapp/wails/v3/pkg/application"
)

func (e *Editor) endsSession() bool {
	return e.quitting || (runtime.GOOS != "darwin" && len(e.windows) <= 1)
}

// shouldQuit runs on the OS event thread. Defer the decision until each window has
// saved its state and asked about unsaved editors, without blocking native events.
func (e *Editor) shouldQuit() bool {
	e.mu.Lock()
	allow := len(e.windows) == 0
	e.mu.Unlock()
	if !allow {
		go e.requestQuit()
	}
	return allow
}

func (e *Editor) requestQuit() {
	e.mu.Lock()
	if e.quitting {
		e.mu.Unlock()
		return
	}
	e.quitting = true
	empty := len(e.windows) == 0
	e.mu.Unlock()
	if empty {
		e.app.Quit()
		return
	}
	for _, win := range e.app.Window.GetAll() {
		win.Close()
	}
}

func (e *Editor) beforeClose(win application.Window, ev *application.WindowEvent) {
	label := win.Name()
	e.mu.Lock()
	state := e.windows[label]
	if state == nil {
		e.mu.Unlock()
		return
	}
	if state.ready && !state.confirmed {
		ev.Cancel()
		first, ends := !state.closing, e.endsSession()
		state.closing = true
		e.mu.Unlock()
		if first {
			send(win, "close-requested", ends)
		}
		return
	}
	delete(e.windows, label)
	quit := len(e.windows) == 0 && e.quitting
	badge := e.bellCount()
	e.mu.Unlock()
	if len(state.bells) > 0 {
		mac.Badge(badge)
	}
	if quit && runtime.GOOS == "darwin" {
		go e.app.Quit()
	}
}

func (e *Editor) confirmClose(win application.Window) {
	label := win.Name()
	e.mu.Lock()
	s := e.windows[label]
	if s == nil || !s.closing || s.confirmed {
		e.mu.Unlock()
		return
	}
	s.confirmed = true
	e.mu.Unlock()
	e.saveBounds(win)
	win.Close()
}

func (e *Editor) bellCount() int {
	count := 0
	for _, state := range e.windows {
		count += len(state.bells)
	}
	return count
}

func (e *Editor) ring(label string, terminal uint32) {
	e.mu.Lock()
	state := e.windows[label]
	if state == nil || state.bells[terminal] {
		e.mu.Unlock()
		return
	}
	state.bells[terminal] = true
	count := e.bellCount()
	e.mu.Unlock()
	mac.Badge(count)
}

func (e *Editor) clearBells(label string) {
	e.mu.Lock()
	state := e.windows[label]
	if state == nil || len(state.bells) == 0 {
		e.mu.Unlock()
		return
	}
	clear(state.bells)
	count := e.bellCount()
	e.mu.Unlock()
	mac.Badge(count)
}
