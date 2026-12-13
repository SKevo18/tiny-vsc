<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Tiny VSC logo">
</p>

<h1 align="center">Tiny VSC</h1>

<p align="center">A fast, batteries-included code editor in the spirit of VS Code. Git, GitHub, language servers, a debugger, the terminal and search come built in, and VS Code extensions install from Open VSX.</p>

> Why: I wanted a simple VS Code-like editor without the AI harness, since I use a terminal based one so I don't need the extra AI features in the IDE. So, I vibecoded this one.

---

This branch runs the same SolidJS workbench and Monaco editor on [Wails v3](https://wails.io/) with a Go backend. **Tiny VSC Wails** installs alongside Tiny VSC and keeps a separate profile. On first run it reads your existing VS Code `settings.json` and `keybindings.json`.

## Features

**Editing**

- Monaco editor with TextMate grammars (Shiki) for 200+ languages, VS Code Dark+ and Light+ themes and the Seti file icons
- Tabs with preview mode, split editor groups, drag & drop between groups, MRU switching, back/forward navigation, session restore, hot exit for untitled files
- Open With from Finder opens a file on its own, like VS Code. Files dragged in from Finder open in editors, copy into the Explorer or paste their quoted paths into a terminal, and Explorer files drag out to other apps on macOS
- Auto save, format on save with external formatters (Prettier, Black, Ruff, gofumpt, rustfmt, php-cs-fixer and more), Emmet, markdownlint with quick fixes
- Local history of every save, with diffs and revert

**Finding things**

- Quick Open (`Cmd+P`) with a fuzzy file index, Search Everywhere (double `Shift`), Recent Files (`Cmd+E`)
- Command palette (`Cmd+Shift+P`), go to line, symbol in file (`@`) and in workspace (`#`)
- Workspace search and replace with regex, match case, whole word, include/exclude globs and streaming results

**Git and GitHub**

- Source Control view: stage/unstage/discard files or single hunks, smart commit, amend, push/pull/sync, publish, stash, branches, tags
- Inline blame, a blame gutter, change markers with peek, merge conflict actions, file history, line history (GitLens style)
- Commit graph with lanes, refs, commit details and file diffs, and the usual actions (checkout, cherry-pick, revert, reset, merge, rebase)
- Built-in GitFlow that detects existing branch names: init, then start/finish feature, bugfix, release or hotfix branches
- Repository insights: contribution calendar, contribution index, commits and churn over time, punchcard, contributors, hotspots and languages
- GitHub: pull requests (list, create, review files, comment, merge, checkout), issues and Actions runs with logs and re-runs
- Commit & Create Pull Request from the commit button. Branches show their pull request, and Purge Merged Branches deletes the ones whose pull request was merged
- Protected branches show a padlock and ask before a commit, from `git.branchProtection` and GitHub's branch protection

**Code intelligence**

- Built-in Language Server Protocol client: completion, hover, signature help, go to definition and references, rename, code actions, formatting, inlay hints, semantic tokens, code lens and diagnostics
- Works with the servers you already have, like gopls, basedpyright, pyright, ruff, typescript-language-server, vue-language-server, rust-analyzer, intelephense, clangd, jdtls, csharp-ls, yaml-language-server
- Problems panel with a workspace scan, Outline, Timeline, TODO panel, bookmarks, Better Comments, Markdown preview, a Python interpreter picker and YARA highlighting

**Run and Debug**

- Debug Adapter Protocol client with debugpy for Python and Delve for Go, `launch.json` support and ready-made configurations
- Conditional breakpoints, hit counts, logpoints and Run to Line, plus variables, watch expressions, call stack, a floating toolbar and a Debug Console REPL
- Run Test and Debug Test lenses for Go, Python, Rust, JS/TS and PHP tests

**Workbench**

- Integrated terminal (xterm.js on a native PTY) with splits, find, links, and a task runner for justfiles, package.json scripts, Makefiles, Cargo, Go and `.vscode/tasks.json`. The scrollbar marks each command that succeeded in green and each that failed in red, and each bell in blue. A bell in a window you are not looking at badges the Dock icon, like Terminal, so you see when an agent such as omp finishes a turn
- One folder per window, like VS Code. Opening a folder that another window shows brings that window forward, and right-clicking the Dock icon opens a recent folder or an empty window
- Settings and keyboard shortcuts editors, JSONC settings files with user and workspace layers, `when` clauses and chords. Default keys follow VS Code, with IntelliJ extras on free keys
- Views can be hidden or reordered and move between the side bars and the panel. Sections resize, and the panel docks on any side
- Built for macOS first. Linux and Windows builds draw their own title bar with a menu bar.

**Extensions**

- Every built-in feature beyond the core is an extension you can disable in the Extensions view (`Cmd+Shift+X`)
- VS Code extensions install from Open VSX, a `.vsix` file or your VS Code extensions folder. Languages, grammars, snippets, themes, settings and keybindings work as in VS Code
- Extensions with code get a subset of the `vscode` API. Web extensions run in a Web Worker, and Node extensions use the `node` on your `PATH`. [docs/extensions.md](docs/extensions.md) lists what is covered

## Install

Run `just build` or download the artifact for your platform from [Wails CI](../../actions/workflows/ci.yml?query=branch%3Awails). Tagged experiments appear as `wails-v*` prereleases, separate from the stable builds.

| Platform | Files |
| --- | --- |
| macOS 14+ (Apple Silicon and Intel) | `.dmg`, `.app.tar.gz` |
| Linux x64 and arm64 | `.AppImage`, `.deb`, `.rpm` |
| Windows 10+ x64 | `-setup.exe` |

Move `Tiny VSC Wails.app` to Applications. The bundle has an ad hoc signature and lacks Apple notarization. If macOS blocks a downloaded copy, verify its source before allowing it in System Settings > Privacy & Security.

Language servers and formatters are not bundled. Tiny VSC finds them on your `PATH` (using your login shell environment) and tells you how to install a missing one when you open a file that needs it.

## Development

Requirements: [Go](https://go.dev/dl/) 1.26+, [Bun](https://bun.sh) 1.3+ and [just](https://just.systems). macOS needs Xcode Command Line Tools. Windows packaging needs NSIS 3. For Linux with GTK 4 and WebKitGTK 6:

```sh
sudo apt install build-essential pkg-config libgtk-4-dev libwebkitgtk-6.0-dev libx11-dev librsvg2-dev librsvg2-bin desktop-file-utils patchelf squashfs-tools
```

```sh
just setup          # install dependencies
just dev            # run the desktop app with hot reload
just dev ~/code/app # open a folder
just web            # open the printed URL in a browser against the same Go backend
just check          # compile Go packages and type-check the frontend
just test           # Go and TypeScript tests
just lint           # go vet and gofmt
just build          # local macOS app in bin/ or native Linux/Windows packages
just build-mac-universal # Apple Silicon and Intel .app, tarball and disk image
```

The code is organized as:

| Path | What |
| --- | --- |
| `internal/` | Go services: files, indexing, search, Git, GitHub, PTYs, language servers, extensions and state |
| `cmd/web` | WebSocket bridge to run the UI in a browser |
| `main.go`, `windows.go`, `menu.go`, `internal/mac` | Wails desktop shell and platform integration |
| `src/workbench` | Workbench layout, views, quick input, notifications |
| `src/editor` | Monaco integration, documents, editor groups, diff editor |
| `src/lib` | Commands, keybindings, settings, RPC client |
| `src/contrib/*` | Core features: search, terminal, output, Settings and Keyboard Shortcuts editors, notification center, Welcome page |
| `extensions/*` | Built-in extensions that can be disabled: git, scm, gitlens, gitgraph, insights, github, lsp, debug, languages, markdown, intellij |

See [docs/architecture.md](docs/architecture.md) for the RPC methods, core events, every extension point and the code conventions.

## Releasing

GitHub Actions publishes an experimental prerelease when a `wails-v*` tag is pushed:

```sh
just release 0.2.0     # bump package.json, update CHANGELOG.md, commit and tag
git push origin HEAD refs/tags/wails-v0.2.0
```

The changelog comes from [Conventional Commits](https://www.conventionalcommits.org) through [git-cliff](https://git-cliff.org).

## License

Tiny VSC is released under the [MIT license](LICENSE).
