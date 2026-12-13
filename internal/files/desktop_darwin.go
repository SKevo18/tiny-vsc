package files

import (
	"context"
	"errors"
	"os"
	"runtime"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
	"golang.org/x/sys/unix"
)

func renameNew(from, to string) error {
	if err := unix.RenamexNp(from, to, unix.RENAME_EXCL); err != nil {
		return &os.PathError{Op: "rename", Path: to, Err: err}
	}
	return nil
}

func reveal(ctx context.Context, path string) error         { return launch(ctx, "open", "-R", "--", path) }
func openExternal(ctx context.Context, target string) error { return launch(ctx, "open", "--", target) }

// NSFileManager does not ask for permission to automate Finder. Load Foundation
// explicitly because the browser bridge also runs without an AppKit application.
func trash(_ context.Context, path string) error {
	foundation, err := purego.Dlopen("/System/Library/Frameworks/Foundation.framework/Foundation", purego.RTLD_LAZY)
	if err != nil {
		return err
	}
	defer purego.Dlclose(foundation)
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	pool := objc.ID(objc.GetClass("NSAutoreleasePool")).Send(objc.RegisterName("new"))
	defer pool.Send(objc.RegisterName("drain"))
	str := objc.ID(objc.GetClass("NSString")).Send(objc.RegisterName("stringWithUTF8String:"), path)
	url := objc.ID(objc.GetClass("NSURL")).Send(objc.RegisterName("fileURLWithPath:"), str)
	manager := objc.ID(objc.GetClass("NSFileManager")).Send(objc.RegisterName("defaultManager"))
	var failure objc.ID
	if !objc.Send[bool](manager, objc.RegisterName("trashItemAtURL:resultingItemURL:error:"), url, uintptr(0), &failure) {
		description := failure.Send(objc.RegisterName("localizedDescription"))
		return errors.New(objc.Send[string](description, objc.RegisterName("UTF8String")))
	}
	return nil
}
