//go:build (!darwin && !linux) || !cgo || ios || android || server || (linux && (gtk3 || purego))

package mac

import "errors"

// CopyImage is only needed by WebKit. WebView2 uses the browser Clipboard API.
func CopyImage(png []byte) error {
	return errors.New("native image clipboard is not available on this platform")
}
