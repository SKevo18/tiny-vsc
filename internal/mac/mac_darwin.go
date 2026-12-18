//go:build cgo && !ios && !server

// Package mac integrates the Dock and native file drags with Wails.
package mac

/*
#cgo LDFLAGS: -framework Cocoa
#include "mac.h"
*/
import "C"

import (
	"errors"
	"math"
	"strings"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Both the callbacks and their targets are installed and used on the AppKit thread.
var (
	newWindow  func()
	openFolder func(string)
)

// Install adds the Dock menu after Wails has created its application delegate.
// It may be called between application.New and Run.
func Install(onNew func(), onFolder func(string)) {
	application.InvokeAsync(func() {
		newWindow, openFolder = onNew, onFolder
		C.tinyInstallDockMenu()
	})
}

//export tinyDockOpen
func tinyDockOpen(path *C.char) {
	if path == nil {
		go newWindow()
	} else {
		go openFolder(C.GoString(path))
	}
}

// nativePaths copies the strings into a retained Foundation array. No Go memory
// is referenced after this call, including when a menu update is queued.
func nativePaths(paths []string) unsafe.Pointer {
	list := C.tinyPaths(C.size_t(len(paths)))
	for _, path := range paths {
		if path != "" && !strings.ContainsRune(path, 0) {
			C.tinyAddPath(list, unsafe.Pointer(unsafe.StringData(path)), C.size_t(len(path)))
		}
	}
	return list
}

// Recent sets the candidate workspace paths, newest first. The Dock checks
// which folders still exist each time the menu opens.
func Recent(folders []string) {
	list := nativePaths(folders)
	application.InvokeAsync(func() { C.tinySetRecent(list) })
}

// Badge shows the background terminal count, clearing the badge at zero.
func Badge(count int) {
	application.InvokeAsync(func() { C.tinyBadge(C.long(count)) })
}

// CopyImage writes the viewer's full-resolution PNG to the system clipboard.
func CopyImage(png []byte) error {
	return application.InvokeSyncWithError(func() error {
		if C.tinyCopyImage(unsafe.Pointer(unsafe.SliceData(png)), C.size_t(len(png))) == 0 {
			return errors.New("cannot write PNG to the pasteboard")
		}
		return nil
	})
}

// StartDrag offers files for copying, using a PNG drawn at scale pixels per point.
func StartDrag(window application.Window, paths []string, image []byte, scale float64) error {
	if len(paths) == 0 || len(image) == 0 || !(scale > 0) || math.IsInf(scale, 1) {
		return errors.New("a file drag needs paths and an image")
	}
	if window == nil {
		return errors.New("the window has no content view")
	}
	list := nativePaths(paths)
	defer C.tinyReleasePaths(list)
	return application.InvokeSyncWithError(func() error {
		// Wails may destroy the window before dispatch, so get the handle here.
		message := C.tinyStartDrag(window.NativeWindow(), list, unsafe.Pointer(unsafe.SliceData(image)), C.size_t(len(image)), C.double(scale))
		if message != nil {
			return errors.New(C.GoString(message))
		}
		return nil
	})
}
