package main

import (
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
	"github.com/wailsapp/wails/v3/pkg/application"
)

type placement struct {
	Bounds application.Rect
	State  application.WindowState
}

type appearance struct {
	Color   string
	Windows map[string]placement
}

func color(value string) (application.RGBA, bool) {
	hex, ok := strings.CutPrefix(strings.TrimSpace(value), "#")
	if !ok {
		return application.RGBA{}, false
	}
	if len(hex) == 3 {
		hex = string([]byte{hex[0], hex[0], hex[1], hex[1], hex[2], hex[2]})
	}
	if len(hex) != 6 && len(hex) != 8 {
		return application.RGBA{}, false
	}
	rgb, err := strconv.ParseUint(hex, 16, 32)
	if len(hex) == 8 {
		rgb >>= 8
	}
	return application.NewRGB(uint8(rgb>>16), uint8(rgb>>8), uint8(rgb)), err == nil
}

func (a *appearance) options(label string) application.WebviewWindowOptions {
	bg, ok := color(a.Color)
	if !ok {
		bg = application.NewRGB(0x1e, 0x1e, 0x1e)
	}
	opts := application.WebviewWindowOptions{Width: 1440, Height: 900, BackgroundColour: bg}
	if p, ok := a.Windows[label]; ok {
		opts.StartState = p.State
		if p.Bounds.Width >= 640 && p.Bounds.Height >= 400 {
			opts.InitialPosition = application.WindowXY
			opts.X, opts.Y = p.Bounds.X, p.Bounds.Y
			opts.Width, opts.Height = p.Bounds.Width, p.Bounds.Height
		}
	}
	return opts
}

func (e *Editor) appearanceFile() string {
	return filepath.Join(e.engine.Paths.DataDir, "windows.json")
}

func (e *Editor) loadAppearance() {
	data, err := os.ReadFile(e.appearanceFile())
	if err == nil {
		err = json.Unmarshal(data, &e.appearance)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		slog.Warn("loading window positions", "err", err)
	}
	if e.appearance.Windows == nil {
		e.appearance.Windows = make(map[string]placement)
	}
}

func (e *Editor) saveAppearance() error {
	data, err := json.Marshal(e.appearance)
	if err != nil {
		return err
	}
	return os.WriteFile(e.appearanceFile(), data, 0600)
}

func (e *Editor) background(value string) error {
	bg, ok := color(value)
	if !ok {
		return rpc.Fail("invalidParams", "invalid window background "+value)
	}
	e.mu.Lock()
	if e.appearance.Color == value {
		e.mu.Unlock()
		return nil
	}
	e.appearance.Color = value
	err := e.saveAppearance()
	e.mu.Unlock()
	for _, win := range e.app.Window.GetAll() {
		win.SetBackgroundColour(bg)
	}
	return err
}

func (e *Editor) saveBounds(win application.Window) {
	label := win.Name()
	state := application.WindowStateNormal
	if win.IsFullscreen() {
		state = application.WindowStateFullscreen
	} else if win.IsMaximised() {
		state = application.WindowStateMaximised
	}
	bounds := win.Bounds()
	e.mu.Lock()
	defer e.mu.Unlock()
	p := e.appearance.Windows[label]
	p.State = state
	if state == application.WindowStateNormal {
		p.Bounds = bounds
	}
	e.appearance.Windows[label] = p
	if err := e.saveAppearance(); err != nil {
		slog.Warn("saving window position", "err", err)
	}
}
