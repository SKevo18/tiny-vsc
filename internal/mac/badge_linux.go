//go:build !android && !server

package mac

import (
	"log/slog"

	"github.com/godbus/dbus/v5"
)

// Badge publishes the terminal count to launchers that understand Unity's
// LauncherEntry signal. The URI identifies the packaged desktop file.
func Badge(count int) {
	bus, err := dbus.SessionBus()
	if err == nil {
		err = bus.Emit("/dev/tiny_vsc/editor", "com.canonical.Unity.LauncherEntry.Update",
			"application://dev.tiny-vsc.editor.wails.desktop", map[string]dbus.Variant{
				"count":         dbus.MakeVariant(int64(count)),
				"count-visible": dbus.MakeVariant(count > 0),
			})
	}
	if err != nil {
		slog.Debug("cannot badge the launcher", "error", err)
	}
}
