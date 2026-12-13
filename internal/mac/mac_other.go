//go:build !darwin || !cgo || ios || server

// Package mac integrates the Dock and native file drags with Wails.
package mac

import (
	"errors"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Install has no Dock menu to configure outside AppKit.
func Install(onNew func(), onFolder func(string)) {}

// Recent is only used by the macOS Dock menu.
func Recent(folders []string) {}

// DroppedPaths leaves drag handling to the embedded browser outside AppKit.
func DroppedPaths() []string { return []string{} }

// StartDrag reports that native file drags require AppKit.
func StartDrag(window application.Window, paths []string, image []byte, scale float64) error {
	return errors.New("dragging files out of a window needs macOS")
}
