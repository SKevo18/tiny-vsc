# Changelog

All notable changes to Tiny VSC are listed here. The format follows [Keep a Changelog](https://keepachangelog.com)
and versions follow [Semantic Versioning](https://semver.org).

## [0.3.1] - 2027-01-01

### Bug fixes

- **window**: Bring a newly opened window to the front

## [0.3.0] - 2026-12-28

### Features

- **problems**: Show a progress bar during a workspace scan
- **problems**: Copy all problems and TODO comments as Markdown

### Bug fixes

- **editor**: Release a file opened with a double click when its tab closes
- **problems**: Keep scanned problems until they are resolved or cleared

### Maintenance

- Check each macOS architecture on its own

## [0.2.2] - 2026-12-18

### Bug fixes

- **terminal**: Paste absolute paths from dropped files and editor tabs
- **editor**: Copy images at full resolution and show the next zoom action

## [0.2.1] - 2026-12-15

### Bug fixes

- **desktop**: Restore Dock window switching and the full Open Recent picker

## [0.2.0] - 2026-12-13

### Features

- Run Tiny VSC on Wails 3 and Go

### Bug fixes

- **terminal**: Keep redirected parent streams out of Windows terminals

### Maintenance

- Ship the Wails desktop app as Tiny VSC

## [0.1.17] - 2026-12-13

### Bug fixes

- **editor**: Stop unrelated snippet suggestions and keep Markdown quiet while typing

## [0.1.16] - 2026-12-11

### Bug fixes

- **editor**: Bundle the Monaco editor worker so diffs render

## [0.1.15] - 2026-12-11

### Features

- **editor**: Follow files changed on disk and ask before overwriting unsaved changes

## [0.1.14] - 2026-12-11

### Features

- **terminal**: Mark bells in blue and successful commands in green in the overview ruler
- **desktop**: Keep each folder in one window, with a Dock menu and a bell badge

### Bug fixes

- **desktop**: Send native menu commands only to the window they target
- **quick-input**: Keep the picker that an accepted command opens
- **scm**: Space repositories apart when several are open

## [0.1.13] - 2026-12-10

### Bug fixes

- **core**: Report a file that was written and then moved away as a rename
- **explorer**: Keep the focus in the tree after a click, like VS Code

## [0.1.12] - 2026-12-09

### Bug fixes

- **editor**: Keep fi/fl standard ligatures off so the cursor stays on its column

## [0.1.11] - 2026-12-09

### Features

- Paste dropped files into the terminal and highlight where a drop lands

## [0.1.10] - 2026-12-06

### Bug fixes

- **scm**: The commit message box keeps its width when the changes list starts or stops scrolling, for example when you collapse it. Its placeholder is just "Message", so it no longer wraps onto a second line in a narrow sidebar

## [0.1.9] - 2026-12-05

### Features

- **terminal**: Shell integration for zsh and bash, like VS Code. Each command marks its prompt in the terminal's overview ruler, greenish blue on the left when it succeeded and red on the right when it failed, also while the output fits without scrolling. Shells and prompts that send OSC 133 marks themselves get them too. `terminal.integrated.shellIntegration.enabled` turns it off

## [0.1.8] - 2026-12-05

### Bug fixes

- **workbench**: Finder lists Tiny VSC under Open With for text and source files, including TypeScript, Rust, Go and other code that macOS does not see as text. 0.1.7 only claimed every file in general, which Finder leaves out of the list

## [0.1.7] - 2026-12-05

### Features

- **workbench**: Opening a file with Tiny VSC from Finder, or dropping it on the Dock icon, opens just that file in a window without a folder, like VS Code. A running Tiny VSC opens it in the window whose folder holds it, else in the focused window. Finder now lists Tiny VSC under Open With for every file
- **workbench**: Files dragged into the window open in editors. Dropped on an editor or its tab bar they open in that group, and a dropped folder opens in a new window
- **explorer**: Files dropped on a folder in the Explorer are copied into it. On macOS, Explorer files drag out to Finder and other apps, which get copies

### Bug fixes

- **workbench**: A file or link dropped where nothing takes it no longer replaces the whole app with the dropped page

## [0.1.6] - 2026-12-05

### Bug fixes

- **explorer**: Files line up with the folders next to them. They no longer leave an empty arrow space in front of their icon, which made them look nested in the folder above

## [0.1.5] - 2026-12-05

### Features

- **editor**: The new `editor.undoHistorySize` setting caps the undo steps kept per file. It defaults to 1000, and 0 keeps every step

### Bug fixes

- **workbench**: Keyboard shortcuts follow the keyboard layout for letters, like VS Code. On QWERTZ keyboards Cmd+Z undid nothing because it was read as Cmd+Y, and Cmd+Shift+Z opened the Debug Console. `[KeyY]` bindings still name the physical key

## [0.1.4] - 2026-12-05

### Bug fixes

- **gitlens**: Copy Remote File URL no longer copies a link to a commit that doesn't have the file, which could never open. It asks you to commit the file first, and the branch link still works for files that aren't committed yet

## [0.1.3] - 2026-12-05

### Features

- **gitlens**: A Copy As submenu in the explorer, on tabs and in the editor copies remote links to the file at the commit or the branch, to the repository and to the commit, or the commit's SHA or message. Links from the editor point at the selected lines and columns. GitHub, GitLab, Bitbucket, Gitea, Azure DevOps and sourcehut remotes are supported
- **editor**: Right-clicking the line numbers opens a menu with the same copy actions for that line, and extensions can add to it through `editor/lineNumber/context`
- **editor**: Copy Relative Path with Range copies a path like `src/a.ts:10:5-12:8`

## [0.1.2] - 2026-12-05

### Features

- **workbench**: The top of the first section and the bottom of the last one can be dragged in every view container, like the borders between sections

### Bug fixes

- **scm**: The empty commit message box keeps its bottom padding when the placeholder wraps, and extension source control inputs grow with their text

## [0.1.1] - 2026-12-05

### Features

- **extensions**: Webviews in views and editor tabs, plus custom editors and panel restore. GitLens' Commit Graph, draw.io and AI chat extensions render
- **extensions**: The `vscode.debug` API with contributed debuggers, adapter factories, trackers, child sessions, function breakpoints and data breakpoints. Tested with debugpy, Delve, js-debug and Java
- **extensions**: Task providers, pseudoterminal tasks, problem matchers, plus `dependsOn`, groups and background tasks in tasks.json
- **testing**: A Testing view for extension test controllers, with coverage
- **extensions**: The authentication API with a built-in GitHub provider, extension source controls in Source Control, and the `vscode.git` API backed by Tiny VSC's Git
- **extensions**: Dependencies on VS Code built-ins that Tiny VSC covers, like `vscode.git`, `vscode.html-language-features` and the language basics, count as installed
- **extensions**: Semantic highlighting, ghost text completions, linked editing, workspace symbols, call and type hierarchy, inline values and debug hover expressions
- **extensions**: Read-only tabs for virtual documents such as Git revisions and content providers
- **extensions**: Extensions are always told telemetry is off and nothing is sent. The `telemetry.logExtensionEvents` setting writes their events to a local file instead
- **workbench**: Cmd/Ctrl+A, undo and redo work in every text field, and the Edit menu has Select All
- **workbench**: Codicons in quick pick labels, and group labels sit on the first row of their group
- **workbench**: A draggable gap between a view container's top content and its first section

### Bug fixes

- **extensions**: Each extension in the Node host gets its own `vscode` object, and `window.activeTextEditor` follows the editor
- **extensions**: Messages to the Node host keep their order, and extensions wait for their dependencies before activating
- **extensions**: Installs pick the build for this platform, large downloads stream to disk, and extensions with a `main` entry run in the Node host
- **extensions**: `workspace.fs.copy` honours `overwrite`, `readFile` returns a Buffer in the Node host, and globs with braces work
- **scm**: More padding in the commit message box

## [0.1.0] - 2026-12-05

### Features

- Scaffold Thicket editor (Tauri 2 + Rust core + Solid + Monaco)
- **workbench**: Custom title bar on Windows and Linux, safe quit, hot exit, Emmet
- **search**: Workspace search and replace view
- **insights**: Repository insights page
- **github**: Pull requests, issues and Actions runs built in
- **terminal**: Integrated terminal and task runner
- **gitgraph**: Commit graph, Git repository view and GitFlow
- **scm**: Source Control view, git commands and status bar
- **intellij**: Local history, TODOs, bookmarks, settings and shortcuts editors
- **languages**: Markdownlint, Python interpreters and test CodeLens
- **lsp**: Language server client, Problems, Outline and Output
- **gitlens**: Inline blame, blame gutter, change markers, hunk staging and history
- **debug**: Run and Debug with the Debug Adapter Protocol
- **extensions**: Let extensions wait for optional dependencies
- **workbench**: Clickable breadcrumbs, Open Recent submenu, explorer chains and no white flash
- **workbench**: Customizable activity bar, resizable sections, movable docks and panel tabs
- **extensions**: VS Code contribution points, Open VSX and the Extensions view
- **git**: Repository open policy, graph section, gitflow detection, branch cleanup and protection
- **extensions**: Vscode API host for browser and Node extensions
- **extensions**: Show contributed explorer/context, editor/title and scm/title menu items
- **github**: Commit and create pull request, purge merged branches, PR badges and protection
- **extensions**: Enable, disable, update and uninstall installed extensions without a reload
- **extensions**: Actionable badge, update checks, health warnings and dependency help
- **workbench**: Every section is a view, drag to reorder, hide, add and custom view containers

### Bug fixes

- **core**: Trash files through NSFileManager on macOS
- **core**: Let searches run side by side
- **keybindings**: Keep VS Code defaults where IntelliJ extras collided
- **keybindings**: Label commands with their primary key
- **editor**: Never drop untitled text on close
- **workbench**: Even palette rows, keyboard dialogs, hover copy button clear of text
- Terminal and TODO follow their views when moved out of the panel
- **settings**: Restore the right schema and language default when registrations go in any order
- **gitlens**: Hovering the space before inline blame no longer opens its hover

### Performance

- Faster startup and a Developer: Startup Performance report

### Refactoring

- **terminal**: Split the find widget's key handling and summary out of the component
- **editor**: Share line marker tracking between features
- Move built-in features into disableable extensions
- Keep preferences, notifications and welcome in core, split markdown preview out
- Register extension keybindings from their extensions
- **core**: Share the stdio transport of language servers and the extension host
- Rename Thicket to Tiny VSC (breaking)

### Documentation

- Add README, MIT license and architecture notes
- Document the debugger, language extras and keybinding policy
- Describe built-in extensions, menus, startup timing and VS Code extension support
- Update the changelog

### Maintenance

- Add rustfmt config and format the Rust sources
- Build every tag into a GitHub release for macOS, Linux and Windows
- Cover globs, fuzzy matching, paths, keybindings and git parsers


