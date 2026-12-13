//go:build (!darwin && !linux) || (darwin && !cgo) || ios || android || server

package mac

// Badge has no numeric launcher count to set on these platforms.
func Badge(count int) {}
