//go:build !windows

package process

import (
	"os/exec"
	"time"
)

// A tool can exit with its output pipes still open in a background child.
func configure(cmd *exec.Cmd) { cmd.WaitDelay = time.Second }
