// Package process resolves the login environment used by terminals, tools and language servers.
package process

import (
	"context"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

var environment = sync.OnceValue(resolve)

type shellEnvironment struct {
	vars map[string]string
	list []string
	dirs []string
	exts []string
}

// Env returns the cached login environment. Callers must not mutate it.
func Env() map[string]string { return environment().vars }

// DefaultShell is the platform fallback when SHELL is unset.
func DefaultShell() string {
	switch runtime.GOOS {
	case "darwin":
		return "/bin/zsh"
	case "windows":
		return "powershell.exe"
	default:
		return "/bin/bash"
	}
}

func resolve() shellEnvironment {
	vars := make(map[string]string)
	for _, entry := range os.Environ() {
		key, value, ok := strings.Cut(entry, "=")
		if key != "" && ok {
			vars[key] = value
		}
	}
	if _, skip := vars["TINY_VSC_SKIP_SHELL_ENV"]; runtime.GOOS != "windows" && !skip {
		maps.Copy(vars, login())
	}
	delete(vars, "TINY_VSC_WEB_TOKEN")
	env := shellEnvironment{vars: vars, list: make([]string, 0, len(vars))}
	for k, v := range vars {
		env.list = append(env.list, k+"="+v)
		if strings.EqualFold(k, "PATH") {
			env.dirs = filepath.SplitList(v)
		}
		if runtime.GOOS == "windows" && strings.EqualFold(k, "PATHEXT") {
			env.exts = strings.Split(v, ";")
		}
	}
	if runtime.GOOS == "windows" && len(env.exts) == 0 {
		env.exts = []string{".exe", ".com", ".cmd", ".bat"}
	}
	return env
}

func login() map[string]string {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = DefaultShell()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	// Interactive startup scripts can print banners before or after the environment.
	const marker = "__TINY_VSC_ENV_7f3a__"
	cmd := exec.CommandContext(ctx, shell, "-l", "-i", "-c", "printf '"+marker+"'; env -0; printf '"+marker+"'")
	cmd.Env = append(os.Environ(), "TINY_VSC_RESOLVING_ENVIRONMENT=1")
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	_, rest, found := strings.Cut(string(out), marker)
	data, _, complete := strings.Cut(rest, marker)
	if !found || !complete {
		return nil
	}
	vars := make(map[string]string)
	for entry := range strings.SplitSeq(data, "\x00") {
		key, value, ok := strings.Cut(entry, "=")
		switch key {
		case "", "PWD", "OLDPWD", "SHLVL", "_", "TINY_VSC_RESOLVING_ENVIRONMENT":
			continue
		}
		if ok {
			vars[key] = value
		}
	}
	return vars
}

// Which resolves executables on the login PATH, including Windows PATHEXT.
func Which(name string) string {
	if name == "" {
		return ""
	}
	if filepath.Base(name) != name {
		if info, err := os.Stat(name); err == nil && info.Mode().IsRegular() {
			return name
		}
		return ""
	}
	env := environment()
	for _, dir := range env.dirs {
		if !filepath.IsAbs(dir) {
			continue
		}
		path := filepath.Join(dir, name)
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && (runtime.GOOS == "windows" || info.Mode()&0111 != 0) {
			return path
		}
		for _, ext := range env.exts {
			if info, err := os.Stat(path + ext); err == nil && info.Mode().IsRegular() {
				return path + ext
			}
		}
	}
	return ""
}

// Command sets up a child with the interactive shell's PATH even when launched from Finder.
func Command(ctx context.Context, name string, args ...string) *exec.Cmd {
	path := Which(name)
	if path == "" {
		path = name
	}
	cmd := exec.CommandContext(ctx, path, args...)
	env := environment().list
	cmd.Env = env[:len(env):len(env)]
	configure(cmd)
	return cmd
}
