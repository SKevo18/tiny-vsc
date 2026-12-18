//go:build cgo && !gtk3 && !android && !server && !purego

package mac

/*
#cgo pkg-config: gtk4
#include <gtk/gtk.h>

static int copyPNG(const void *data, size_t length) {
	GdkDisplay *display = gdk_display_get_default();
	if (!display || !length) return FALSE;
	GBytes *bytes = g_bytes_new(data, length);
	GdkContentProvider *provider = gdk_content_provider_new_for_bytes("image/png", bytes);
	g_bytes_unref(bytes);
	gboolean ok = gdk_clipboard_set_content(gdk_display_get_clipboard(display), provider);
	g_object_unref(provider);
	return ok;
}
*/
import "C"

import (
	"errors"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// CopyImage offers the PNG to other applications through the GTK clipboard.
func CopyImage(png []byte) error {
	return application.InvokeSyncWithError(func() error {
		if C.copyPNG(unsafe.Pointer(unsafe.SliceData(png)), C.size_t(len(png))) == 0 {
			return errors.New("cannot write PNG to the clipboard")
		}
		return nil
	})
}
