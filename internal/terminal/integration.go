package terminal

import (
	"bytes"
	_ "embed"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
)

var (
	//go:embed shell_integration/zshenv.zsh
	zshenv []byte
	//go:embed shell_integration/zprofile.zsh
	zprofile []byte
	//go:embed shell_integration/zshrc.zsh
	zshrc []byte
	//go:embed shell_integration/integration.zsh
	zshIntegration []byte
	//go:embed shell_integration/bashrc.bash
	bashrc []byte
)

type startupFile struct {
	name string
	data []byte
}

// inject enables OSC 633 markers without replacing startup files for commands or scripts.
func inject(dir, shell string, args []string, userZdotdir *string) ([]string, []string) {
	if runtime.GOOS == "windows" {
		return args, nil
	}
	login := false
	for _, arg := range args {
		switch arg {
		case "-l", "--login":
			login = true
		case "-i", "--interactive":
		default:
			return args, nil
		}
	}

	name := filepath.Base(shell)
	dir = filepath.Join(dir, name)
	var err error
	switch name {
	case "zsh":
		err = install(dir, startupFile{".zshenv", zshenv}, startupFile{".zprofile", zprofile}, startupFile{".zshrc", zshrc}, startupFile{"integration.zsh", zshIntegration})
		if err == nil {
			env := []string{"ZDOTDIR=" + dir}
			if userZdotdir != nil {
				env = append(env, "TINY_VSC_USER_ZDOTDIR="+*userZdotdir)
			}
			return args, env
		}
	case "bash":
		err = install(dir, startupFile{"bashrc", bashrc})
		if err == nil {
			var env []string
			if login {
				env = []string{"TINY_VSC_SHELL_LOGIN=1"}
			}
			return []string{"--init-file", filepath.Join(dir, "bashrc")}, env
		}
	default:
		return args, nil
	}
	// Failure to install command markers shouldn't prevent opening a terminal.
	slog.Warn("cannot write shell integration", "shell", shell, "error", err)
	return args, nil
}

func install(dir string, files ...startupFile) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	for _, file := range files {
		path := filepath.Join(dir, file.name)
		if current, err := os.ReadFile(path); err == nil && bytes.Equal(current, file.data) {
			continue
		}
		// A concurrent shell must never source a partially rewritten startup file.
		tmp, err := os.CreateTemp(dir, ".startup-*")
		if err != nil {
			return err
		}
		_, err = tmp.Write(file.data)
		if closeErr := tmp.Close(); err == nil {
			err = closeErr
		}
		if err == nil {
			err = os.Rename(tmp.Name(), path)
		}
		if err != nil {
			os.Remove(tmp.Name())
			return err
		}
	}
	return nil
}
