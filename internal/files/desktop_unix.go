//go:build darwin || linux

package files

import (
	"context"
	"os"
	"syscall"

	"github.com/SKevo18/tiny-vsc/internal/process"
)

func hardLinks(meta os.FileInfo) uint64 {
	return uint64(meta.Sys().(*syscall.Stat_t).Nlink)
}

// launch lets the external app outlive the RPC that opened it.
func launch(ctx context.Context, name string, args ...string) error {
	cmd := process.Command(context.WithoutCancel(ctx), name, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}
