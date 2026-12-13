// Package core runs the editor services shared by the Wails app and the browser bridge.
package core

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/channels"
	"github.com/SKevo18/tiny-vsc/internal/extensions"
	"github.com/SKevo18/tiny-vsc/internal/files"
	"github.com/SKevo18/tiny-vsc/internal/git"
	"github.com/SKevo18/tiny-vsc/internal/process"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
	"github.com/SKevo18/tiny-vsc/internal/terminal"
	"github.com/SKevo18/tiny-vsc/internal/workspace"
)

const Name = "Tiny VSC Wails"

// StandardPaths keeps the experimental build separate from the stable editor.
func StandardPaths() (rpc.Paths, error) {
	config, err := os.UserConfigDir()
	if err != nil {
		return rpc.Paths{}, err
	}
	data := config
	if runtime.GOOS == "linux" {
		data = os.Getenv("XDG_DATA_HOME")
		if !filepath.IsAbs(data) {
			home, err := os.UserHomeDir()
			if err != nil {
				return rpc.Paths{}, err
			}
			data = filepath.Join(home, ".local", "share")
		}
	}
	return rpc.Paths{ConfigDir: filepath.Join(config, Name, "User"), DataDir: filepath.Join(data, Name, "State")}, nil
}

// Version reads the single release version from the frontend manifest.
func Version(manifest []byte) (string, error) {
	var p struct{ Version string }
	if err := json.Unmarshal(manifest, &p); err != nil {
		return "", err
	}
	if p.Version == "" {
		return "", errors.New("missing version in package.json")
	}
	return p.Version, nil
}

type Core struct {
	Paths     rpc.Paths
	Files     *files.Service
	Views     *extensions.Service
	channels  *channels.Service
	terminals *terminal.Service
	workspace *workspace.Service
	handlers  map[string]rpc.Handler
	info      map[string]string
}

func New(paths rpc.Paths, version string, emit rpc.Emit) (*Core, error) {
	for _, dir := range []string{paths.ConfigDir, paths.DataDir} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
	}
	go process.Env()
	c := &Core{Paths: paths, Files: files.New(paths), Views: extensions.New(paths, version),
		channels: channels.New(paths, emit), terminals: terminal.New(paths, emit, version), workspace: workspace.New(emit),
		info: appInfo(paths, version)}
	vcs := git.New(version)
	c.handlers = map[string]rpc.Handler{
		"fs": c.Files.FS, "store": c.Files.Store, "history": c.Files.History,
		"workspace": c.workspace.Workspace, "index": c.workspace.Index, "search": c.workspace.Search,
		"git": vcs.Git, "github": vcs.GitHub,
		"proc": process.Call, "pty": c.terminals.PTY,
		"dap": c.channels.DAP, "lsp": c.channels.LSP, "exthost": c.channels.ExtHost,
		"extensions": c.Views.Extensions, "webview": c.Views.Webview,
	}
	return c, nil
}

func appInfo(paths rpc.Paths, version string) map[string]string {
	platform, arch := runtime.GOOS, runtime.GOARCH
	if platform == "darwin" {
		platform = "macos"
	}
	switch arch {
	case "arm64":
		arch = "aarch64"
	case "amd64":
		arch = "x86_64"
	case "386":
		arch = "x86"
	}
	home, _ := os.UserHomeDir()
	return map[string]string{"version": version, "platform": platform, "arch": arch, "home": home,
		"configDir": paths.ConfigDir, "dataDir": paths.DataDir, "pathSeparator": string(filepath.Separator), "runId": rand.Text()}
}

func (c *Core) Call(ctx context.Context, method string, params json.RawMessage) (any, error) {
	if method == "app.info" {
		return c.info, nil
	}
	ns, name, ok := strings.Cut(method, ".")
	handle := c.handlers[ns]
	if !ok || handle == nil {
		return nil, rpc.Unknown(method)
	}
	if len(params) == 0 {
		params = json.RawMessage("{}")
	}
	return handle(ctx, name, params)
}

func (c *Core) Close() {
	c.workspace.Close()
	c.terminals.Close()
	c.channels.Close()
	if err := c.Files.Flush(); err != nil {
		slog.Error("saving editor state", "err", err)
	}
}
