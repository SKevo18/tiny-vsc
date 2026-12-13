import type { Disposer } from './emitter';

export interface SettingSchema {
    default: unknown;
    description: string;
    type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';
    enum?: string[];
    /** Scalar types accepted as a shorthand for setting every field of an object. */
    shorthand?: ('boolean' | 'string')[];
}

const s = (type: SettingSchema['type'], value: unknown, description: string, values?: string[]): SettingSchema => ({ type, default: value, description, enum: values });

/**
 * Every built-in setting with its default. Defaults follow the VS Code defaults, adjusted to the
 * author's VS Code setup (font, autosave, format on save, no minimap, activity bar on top).
 */
export const SETTINGS: Record<string, SettingSchema> = {
    'editor.fontFamily': s('string', "'Cascadia Code ExtraLight', 'Cascadia Code', Menlo, Monaco, 'Courier New', monospace", 'Font family of the editor.'),
    'editor.fontSize': s('number', 12, 'Font size in pixels.'),
    'editor.fontWeight': s('string', 'normal', 'Font weight.'),
    'editor.lineHeight': s('number', 0, 'Line height. 0 computes it from the font size.'),
    'editor.fontLigatures': s('boolean', true, "Enable the font's code ligatures (contextual alternates). Standard ligatures such as fi and fl stay off."),
    'editor.tabSize': s('number', 4, 'Spaces per tab.'),
    'editor.insertSpaces': s('boolean', true, 'Insert spaces when pressing Tab.'),
    'editor.detectIndentation': s('boolean', true, 'Detect indentation from file content.'),
    'editor.wordWrap': s('string', 'off', 'How lines wrap.', ['off', 'on', 'wordWrapColumn', 'bounded']),
    'editor.wordWrapColumn': s('number', 80, 'Column to wrap at.'),
    'editor.minimap.enabled': s('boolean', false, 'Show the minimap.'),
    'editor.renderWhitespace': s('string', 'selection', 'How whitespace renders.', ['none', 'boundary', 'selection', 'trailing', 'all']),
    'editor.rulers': s('array', [], 'Vertical rulers at these columns.'),
    'editor.cursorBlinking': s('string', 'blink', 'Cursor animation style.', ['blink', 'smooth', 'phase', 'expand', 'solid']),
    'editor.cursorStyle': s('string', 'line', 'Cursor style.', ['line', 'block', 'underline', 'line-thin', 'block-outline', 'underline-thin']),
    'editor.cursorSmoothCaretAnimation': s('string', 'off', 'Smooth caret animation.', ['off', 'explicit', 'on']),
    'editor.smoothScrolling': s('boolean', false, 'Animate scrolling.'),
    'editor.lineNumbers': s('string', 'on', 'Line number style.', ['on', 'off', 'relative', 'interval']),
    'editor.renderLineHighlight': s('string', 'line', 'Current line highlight.', ['none', 'gutter', 'line', 'all']),
    'editor.formatOnSave': s('boolean', true, 'Format a file when saving it.'),
    'editor.formatOnPaste': s('boolean', false, 'Format pasted content.'),
    'editor.formatOnType': s('boolean', false, 'Format the line after typing.'),
    'editor.defaultFormatter': s('string', '', 'Formatter id. Accepts VS Code extension ids such as esbenp.prettier-vscode.'),
    'editor.bracketPairColorization.enabled': s('boolean', true, 'Colorize matching brackets.'),
    'editor.guides.bracketPairs': s('boolean', false, 'Bracket pair guides.'),
    'editor.guides.indentation': s('boolean', true, 'Indentation guides.'),
    'editor.stickyScroll.enabled': s('boolean', true, 'Keep enclosing scopes pinned at the top.'),
    'editor.unicodeHighlight.ambiguousCharacters': s('boolean', false, 'Highlight ambiguous characters.'),
    'editor.unicodeHighlight.invisibleCharacters': s('boolean', false, 'Highlight invisible characters.'),
    'editor.quickSuggestions': {
        ...s('object', { other: 'offWhenInlineCompletions', comments: 'off', strings: 'off' }, 'Show suggestions automatically while typing in code, comments and strings.'),
        shorthand: ['boolean', 'string'],
    },
    'editor.snippetSuggestions': s('string', 'inline', 'Where snippets appear in suggestions.', ['top', 'bottom', 'inline', 'none']),
    'editor.suggest.showSnippets': s('boolean', true, 'Show snippets in the suggestions list.'),
    'editor.suggest.insertMode': s('string', 'insert', 'How completions insert.', ['insert', 'replace']),
    'editor.inlayHints.enabled': s('string', 'on', 'Inlay hints.', ['on', 'off', 'onUnlessPressed', 'offUnlessPressed']),
    'editor.linkedEditing': s('boolean', false, 'Rename matching HTML tags together.'),
    'editor.scrollBeyondLastLine': s('boolean', true, 'Scroll past the last line.'),
    'editor.undoHistorySize': s('number', 1000, 'Most undo steps kept per file. Typing adds about one step per word. 0 keeps every step.'),
    'editor.mouseWheelZoom': s('boolean', false, 'Zoom with Cmd/Ctrl and the mouse wheel.'),
    'editor.semanticHighlighting.enabled': s('boolean', true, 'Use semantic tokens from language servers.'),
    'editor.codeLens': s('boolean', true, 'Show code lenses.'),
    'editor.folding': s('boolean', true, 'Enable code folding.'),
    'editor.acceptSuggestionOnEnter': s('string', 'on', 'Accept suggestions with Enter.', ['on', 'smart', 'off']),
    'editor.wordBasedSuggestions': s('string', 'matchingDocuments', 'Word based completions.', ['off', 'currentDocument', 'matchingDocuments', 'allDocuments']),
    'emmet.showExpandedAbbreviation': s('string', 'always', 'Show Emmet abbreviations as suggestions.', ['never', 'always', 'inMarkupAndStylesheetFilesOnly']),
    'emmet.includeLanguages': s('object', {}, 'Extra languages with Emmet, mapped to an Emmet syntax, like {"templ": "html"}.'),
    'diffEditor.ignoreTrimWhitespace': s('boolean', false, 'Ignore leading and trailing whitespace in diffs.'),
    'diffEditor.renderSideBySide': s('boolean', true, 'Side by side diffs. False shows inline diffs.'),
    'diffEditor.hideUnchangedRegions.enabled': s('boolean', false, 'Collapse unchanged regions in diffs.'),
    'files.autoSave': s('string', 'afterDelay', 'Auto save mode.', ['off', 'afterDelay', 'onFocusChange', 'onWindowChange']),
    'files.autoSaveDelay': s('number', 1000, 'Delay in ms for afterDelay auto save.'),
    'files.exclude': s('object', { '**/.git': true, '**/.svn': true, '**/.hg': true, '**/.DS_Store': true, '**/Thumbs.db': true, '**/__pycache__': true }, 'Globs hidden from the explorer and quick open.'),
    'files.trimTrailingWhitespace': s('boolean', false, 'Trim trailing whitespace on save.'),
    'files.insertFinalNewline': s('boolean', false, 'Insert a final newline on save.'),
    'files.trimFinalNewlines': s('boolean', false, 'Trim extra final newlines on save.'),
    'files.eol': s('string', 'auto', 'Default line ending.', ['auto', '\n', '\r\n']),
    'files.associations': s('object', {}, 'Map globs or extensions to language ids, like {"*.tpl": "html"}.'),
    'files.hotExit': s('string', 'onExit', 'Remember untitled files with text between sessions.', ['off', 'onExit', 'onExitAndWindowClose']),
    'search.exclude': s('object', { '**/node_modules': true, '**/bower_components': true, '**/*.code-search': true }, 'Globs excluded from search.'),
    'search.useIgnoreFiles': s('boolean', true, 'Respect .gitignore and .ignore files when searching.'),
    'search.maxResults': s('number', 20000, 'Maximum number of search matches.'),
    'explorer.confirmDelete': s('boolean', false, 'Confirm before deleting files.'),
    'explorer.confirmDragAndDrop': s('boolean', false, 'Confirm moves by drag and drop.'),
    'explorer.compactFolders': s('boolean', true, 'Render single-child folder chains on one row.'),
    'explorer.autoReveal': s('boolean', true, 'Reveal the active file in the explorer.'),
    'explorer.sortOrder': s('string', 'default', 'Sort order.', ['default', 'mixed', 'filesFirst', 'type', 'modified']),
    'explorer.fileNesting.enabled': s('boolean', false, 'Nest related files under a parent file.'),
    'explorer.fileNesting.patterns': s('object', {}, 'File nesting patterns.'),
    'workbench.colorTheme': s('string', 'Dark+', 'Color theme.', ['Dark+', 'Light+']),
    'workbench.activityBar.location': s('string', 'top', 'Where the activity bar is.', ['default', 'top', 'hidden']),
    'workbench.sideBar.location': s('string', 'left', 'Side bar position.', ['left', 'right']),
    'workbench.startupEditor': s('string', 'none', 'Editor shown at startup.', ['none', 'welcomePage']),
    'workbench.editor.enablePreview': s('boolean', true, 'Open single-clicked files in preview tabs.'),
    'workbench.editor.showTabs': s('string', 'multiple', 'Tab display.', ['multiple', 'single', 'none']),
    'workbench.editor.empty.hint': s('string', 'hidden', 'Hint in empty editors.', ['text', 'hidden']),
    'workbench.tree.indent': s('number', 8, 'Tree indentation in pixels.'),
    'workbench.tree.renderIndentGuides': s('string', 'onHover', 'Tree indent guides.', ['none', 'onHover', 'always']),
    'workbench.statusBar.visible': s('boolean', true, 'Show the status bar.'),
    'window.zoomLevel': s('number', 0, 'Zoom level. Each step is 10%.'),
    'window.title': s('string', '${rootName}${separator}${activeEditorShort}', 'Window title template.'),
    'terminal.integrated.fontFamily': s('string', '', 'Terminal font. Empty uses editor.fontFamily.'),
    'terminal.integrated.fontSize': s('number', 12, 'Terminal font size.'),
    'terminal.integrated.lineHeight': s('number', 1, 'Terminal line height multiplier.'),
    'terminal.integrated.scrollback': s('number', 10000, 'Lines kept in the terminal buffer.'),
    'terminal.integrated.shellIntegration.enabled': s('boolean', true, 'Start zsh and bash with startup files that report each prompt and exit code, which mark the commands in the overview ruler.'),
    'terminal.integrated.cursorBlinking': s('boolean', false, 'Blink the terminal cursor.'),
    'terminal.integrated.cursorStyle': s('string', 'block', 'Terminal cursor style.', ['block', 'underline', 'line']),
    'terminal.integrated.defaultProfile.osx': s('string', '', 'Shell for new terminals on macOS. Empty uses $SHELL.'),
    'terminal.integrated.defaultProfile.linux': s('string', '', 'Shell for new terminals on Linux. Empty uses $SHELL.'),
    'terminal.integrated.defaultProfile.windows': s('string', '', 'Shell for new terminals on Windows.'),
    'terminal.integrated.enableMultiLinePasteWarning': s('string', 'never', 'Warn before pasting multiple lines.', ['auto', 'always', 'never']),
    'terminal.integrated.copyOnSelection': s('boolean', false, 'Copy selected terminal text automatically.'),
    'git.enabled': s('boolean', true, 'Enable git integration.'),
    'git.path': s('string', '', 'Path to the git executable.'),
    'git.autofetch': s('boolean', true, 'Fetch from remotes periodically.'),
    'git.autofetchPeriod': s('number', 180, 'Seconds between auto fetches.'),
    'git.confirmSync': s('boolean', false, 'Confirm before syncing.'),
    'git.enableSmartCommit': s('boolean', true, 'Commit all changes when nothing is staged.'),
    'git.autoRepositoryDetection': s('string', 'subFolders', 'Where to look for repositories.', ['true', 'false', 'subFolders', 'openEditors']),
    'git.openRepositoryInParentFolders': s('string', 'always', 'Open repositories in parent folders.', ['always', 'never', 'prompt']),
    'git.replaceTagsWhenPull': s('boolean', true, 'Replace local tags with remote tags on pull.'),
    'git.rebaseWhenSync': s('boolean', false, 'Rebase instead of merge when syncing.'),
    'git.pruneOnFetch': s('boolean', false, 'Prune when fetching.'),
    'git.defaultBranchName': s('string', 'main', 'Name of the first branch in new repositories.'),
    'git.branchPrefix': s('string', '', 'Prefix for new branch names.'),
    'git.inlineBlame.enabled': s('boolean', true, 'Show blame for the current line at the end of the line.'),
    'git.decorations.enabled': s('boolean', true, 'Color files by git status in the explorer.'),
    'git.postCommitCommand': s('string', 'none', 'Run after a commit.', ['none', 'push', 'sync']),
    'git.confirmForcePush': s('boolean', true, 'Confirm before force pushing.'),
    'git.graph.showRemoteBranches': s('boolean', true, 'Show remote branches in the commit graph.'),
    'git.graph.showStashes': s('boolean', true, 'Show stashes in the commit graph.'),
    'gitflow.prefix.feature': s('string', 'feature/', 'Prefix of gitflow feature branches (git config gitflow.prefix.feature wins).'),
    'gitflow.prefix.bugfix': s('string', 'bugfix/', 'Prefix of gitflow bugfix branches.'),
    'gitflow.prefix.release': s('string', 'release/', 'Prefix of gitflow release branches.'),
    'gitflow.prefix.hotfix': s('string', 'hotfix/', 'Prefix of gitflow hotfix branches.'),
    'gitflow.prefix.support': s('string', 'support/', 'Prefix of gitflow support branches.'),
    'gitflow.prefix.versiontag': s('string', '', 'Prefix of release tags, like v.'),
    'github.token': s('string', '', 'GitHub token. Empty uses GH_TOKEN, GITHUB_TOKEN or `gh auth token`.'),
    'githubPullRequests.pullBranch': s('string', 'never', 'Pull the branch after its pull request merged.', ['never', 'prompt', 'always']),
    'githubPullRequests.pushBranch': s('string', 'always', 'Push the branch when creating a pull request.', ['prompt', 'always']),
    'githubPullRequests.createOnPublishBranch': s('string', 'never', 'Offer a pull request after publishing a branch.', ['never', 'ask']),
    'githubPullRequests.defaultMergeMethod': s('string', 'squash', 'Default merge method.', ['merge', 'squash', 'rebase']),
    'lsp.enabled': s('boolean', true, 'Start language servers for open files.'),
    'lsp.servers': s('object', {}, 'Override or add language servers: {"go": {"command": "gopls", "args": []}}.'),
    'gopls': s('object', { 'formatting.gofumpt': true }, 'Settings passed to gopls.'),
    'python.analysis.typeCheckingMode': s('string', 'basic', 'Pyright type checking mode.', ['off', 'basic', 'standard', 'strict']),
    'python.defaultInterpreterPath': s('string', 'python3', 'Python interpreter used by tools and the language server.'),
    'prettier.tabWidth': s('number', 4, 'Prettier tab width.'),
    'prettier.printWidth': s('number', 240, 'Prettier print width.'),
    'prettier.singleQuote': s('boolean', false, 'Prettier single quotes.'),
    'html.format.enable': s('boolean', false, 'Built-in HTML formatter.'),
    'comments.highlight.enabled': s('boolean', true, 'Highlight tagged comments such as TODO, ! and ? (Better Comments).'),
    'comments.highlight.tags': s('array', [], 'Extra comment tags: [{"tag": "note", "color": "#3498DB"}].'),
    'localHistory.enabled': s('boolean', true, 'Keep a local copy of every saved version of a file.'),
    'breadcrumbs.enabled': s('boolean', true, 'Show breadcrumbs above the editor.'),
    'problems.decorations.enabled': s('boolean', true, 'Color files with problems in the explorer.'),
};

/** Registrations of each key, newest last, over the schema the key had before the first one. */
const registrations = new Map<string, { base: SettingSchema | undefined; entries: SettingSchema[] }>();

/**
 * Declares settings of a feature module so they get defaults, validation and completions. A key holds the
 * newest live registration, so disposing registrations in any order leaves the right schema in place.
 */
export function registerSettings(schemas: Record<string, SettingSchema>): Disposer {
    for (const [key, schema] of Object.entries(schemas)) {
        const stack = registrations.get(key) ?? { base: SETTINGS[key], entries: [] };
        registrations.set(key, stack);
        stack.entries.push(schema);
        SETTINGS[key] = schema;
    }
    return () => {
        for (const [key, schema] of Object.entries(schemas)) {
            const stack = registrations.get(key);
            const index = stack?.entries.lastIndexOf(schema) ?? -1;
            if (!stack || index === -1) continue;
            stack.entries.splice(index, 1);
            const top = stack.entries.at(-1) ?? stack.base;
            if (top) SETTINGS[key] = top;
            else delete SETTINGS[key];
            if (stack.entries.length === 0) registrations.delete(key);
        }
    };
}

/** JSON schema for settings.json, used for validation and completions in the editor. */
export function settingsJsonSchema(): object {
    const properties: Record<string, object> = {};
    for (const [key, schema] of Object.entries(SETTINGS)) {
        const type = schema.shorthand ? [schema.type, ...schema.shorthand] : schema.type;
        properties[key] = { type, default: schema.default, description: schema.description, ...(schema.enum ? { enum: schema.enum } : {}) };
    }
    return { type: 'object', properties, patternProperties: { '^\\[.*\\]$': { type: 'object', properties } }, additionalProperties: true };
}
