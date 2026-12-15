import { createEffect, createRoot, on } from 'solid-js';
import { getDocument, isUntitled, pickSavePath, revertDocument, saveAllDocuments, saveDocument, saveDocumentAs, setDocumentLanguage } from '../editor/documents';
import {
    activeGroup,
    activeInput,
    activateInput,
    closeAllEditors,
    closeEditor,
    closeEditors,
    cycleEditor,
    diffInput,
    editorState,
    focusGroupAt,
    inputPath,
    inputTitle,
    navigate,
    openEditor,
    newUntitledFile,
    openFile,
    openEditorAtIndex,
    openInputs,
    reopenClosedEditor,
    splitGroup,
} from '../editor/editors';
import { allLanguages } from '../editor/languages';
import { applyColorTheme } from '../editor/highlight';
import { type Command, executeCommand, registerCommands } from '../lib/commands';
import { basename, dirname, pathFromUri, tildify } from '../lib/paths';
import { startupReport } from '../lib/perf';
import { appInfo, isMac } from '../lib/platform';
import { call, desktop, isDesktop } from '../lib/rpc';
import { importVsCodeConfig, setting, updateSetting, userKeybindingsFile, userSettingsFile } from '../lib/settings';
import { SETTINGS } from '../lib/settings-schema';
import { openRecentFiles, openSearchEverywhere, noteRecentFile } from '../quickaccess/providers';
import { colorThemes } from '../theme/theme';
import { layout, type PanelPosition, setLayout, setPanelPosition, setSidebarPosition, showPanelView, showSidebarView, sidebarOnRight, toggleAuxiliaryBar, togglePanel, toggleSidebar } from '../workbench/layout';
import { moveViewTo } from '../workbench/viewmenus';
import { newViewContainer } from '../workbench/viewcontainers';
import { allViews, moveTargets, resetViewLocations, viewPlacement } from '../workbench/views';
import { notify } from '../workbench/notifications';
import { closeQuickInput, openQuickAccess, showQuickPick } from '../workbench/quickinput';
import { openFolderInNewWindow, pickFolder, recentWorkspaces, switchWorkspace, workspace, workspaceRoot } from '../workspace';
import { diffSide, diffSidePath } from '../extensions/host/main/git-api';

async function saveAs() {
    const input = activeInput();
    if (input?.kind !== 'file') return;
    const doc = getDocument(input.path);
    if (!doc) return;
    const target = await pickSavePath(isUntitled(input.path) ? (workspaceRoot() ?? undefined) : input.path);
    if (!target) return;
    await saveDocumentAs(doc, target);
    if (isUntitled(input.path)) doc.setDirty(false);
    await closeEditor(editorState.activeGroupId, input.id, true);
    await openFile(target);
}

async function save() {
    const input = activeInput();
    // A custom text editor edits the document of its file, which saves like the file's own tab.
    if (input?.kind === 'webview' && input.resource && getDocument(pathFromUri(input.resource))) return saveDocument(pathFromUri(input.resource));
    if (input?.kind !== 'file') return;
    if (isUntitled(input.path)) await saveAs();
    else await saveDocument(input.path);
}

function setZoom(level: number) {
    void updateSetting('window.zoomLevel', level);
}

export function applyZoom(): void {
    const factor = 1.2 ** setting<number>('window.zoomLevel');
    if (isDesktop) void desktop().Window.SetZoom(factor);
    else document.documentElement.style.zoom = String(factor);
}

/** Picks a recent folder for this window. Holding Cmd (Ctrl elsewhere) or the item's button opens it in a new one, like VS Code. */
async function openRecent() {
    const recent = await recentWorkspaces();
    const home = appInfo().home;
    let newWindow = false;
    const listening = new AbortController();
    const track = (event: KeyboardEvent | MouseEvent) => {
        newWindow = event.metaKey || event.ctrlKey;
    };
    window.addEventListener('keydown', track, { capture: true, signal: listening.signal });
    window.addEventListener('mousedown', track, { capture: true, signal: listening.signal });
    const inNewWindow = (path: string) => () => {
        closeQuickInput();
        void openFolderInNewWindow(path);
    };
    const picked = await showQuickPick({
        title: 'Open Recent',
        placeholder: `Select a folder to open (hold ${isMac ? 'Cmd' : 'Ctrl'} to open in a new window)`,
        items: recent.map((path) => ({
            label: basename(path),
            description: tildify(dirname(path), home),
            icon: 'folder',
            path,
            buttons: [{ icon: 'empty-window', tooltip: 'Open in New Window', run: inNewWindow(path) }],
        })),
        matchOnDescription: true,
    }).finally(() => listening.abort());
    if (!picked) return;
    if (newWindow) await openFolderInNewWindow(picked.path);
    else await switchWorkspace(picked.path);
}

async function changeLanguageMode() {
    const input = activeInput();
    const doc = input?.kind === 'file' ? getDocument(input.path) : undefined;
    if (!doc) return;
    const picked = await showQuickPick({
        placeholder: 'Select Language Mode',
        items: allLanguages().map((l) => ({ label: l.name, description: `(${l.id})`, id: l.id, picked: l.id === doc.languageId() })),
        matchOnDescription: true,
    });
    if (picked) await setDocumentLanguage(doc, picked.id);
}

async function selectTheme() {
    const current = setting<string>('workbench.colorTheme');
    const themes = colorThemes().toSorted((a, b) => a.kind.localeCompare(b.kind));
    const picked = await showQuickPick({
        placeholder: 'Select Color Theme',
        items: themes.map((theme, index) => ({
            label: theme.name,
            description: theme.name === current ? 'current' : undefined,
            separator: themes[index - 1]?.kind === theme.kind ? undefined : `${theme.kind} themes`,
        })),
        activeIndex: Math.max(0, themes.findIndex((t) => t.name === current)),
        onActive: (item) => item && void applyColorTheme(item.label),
    });
    await applyColorTheme(picked?.label ?? current);
    if (picked) await updateSetting('workbench.colorTheme', picked.label);
}

async function openConfigFile(path: string) {
    if (path) await openFile(path);
}

function editorPicker(delta: number) {
    const entries = openInputs();
    if (entries.length === 0) return;
    void showQuickPick({
        placeholder: 'Select an editor to open',
        quickNavigate: true,
        activeIndex: entries.length > 1 ? (delta > 0 ? 1 : entries.length - 1) : 0,
        items: entries.map(({ group, input }) => ({ label: inputTitle(input), description: inputPath(input) ? dirname(inputPath(input) ?? '') : undefined, fileIcon: basename(inputPath(input) ?? inputTitle(input)), group, input })),
        onAccept: (item) => {
            if (item) activateInput(item.group.id, item.input.id);
        },
    });
}

function viewCommands(): Command[] {
    const view = (id: string, sidebar: string, title: string): Command => ({ id, title, category: 'View', run: () => showSidebarView(sidebar) });
    return [
        view('workbench.view.explorer', 'explorer', 'Show Explorer'),
        view('workbench.view.search', 'search', 'Show Search'),
        view('workbench.view.scm', 'scm', 'Show Source Control'),
        view('workbench.view.git', 'git', 'Show Git Repository'),
        view('workbench.view.github', 'github', 'Show GitHub'),
        { id: 'workbench.actions.view.problems', title: 'Toggle Problems', category: 'View', run: () => showPanelView('problems', true) },
        { id: 'workbench.action.output.toggleOutput', title: 'Toggle Output', category: 'View', run: () => showPanelView('output', true) },
        { id: 'workbench.action.toggleSidebarVisibility', title: 'Toggle Primary Side Bar Visibility', category: 'View', run: toggleSidebar },
        { id: 'workbench.action.togglePanel', title: 'Toggle Panel Visibility', category: 'View', run: togglePanel },
        { id: 'workbench.action.toggleMaximizedPanel', title: 'Toggle Maximized Panel', category: 'View', run: () => setLayout({ panelMaximized: !layout().panelMaximized, panelVisible: true }) },
        { id: 'workbench.action.toggleZenMode', title: 'Toggle Zen Mode', category: 'View', run: () => setLayout({ zenMode: !layout().zenMode }) },
        { id: 'workbench.action.toggleStatusbarVisibility', title: 'Toggle Status Bar Visibility', category: 'View', run: () => updateSetting('workbench.statusBar.visible', !setting<boolean>('workbench.statusBar.visible')) },
        { id: 'workbench.action.toggleMinimap', title: 'Toggle Minimap', category: 'View', run: () => updateSetting('editor.minimap.enabled', !setting<boolean>('editor.minimap.enabled')) },
        { id: 'editor.action.toggleWordWrap', title: 'Toggle Word Wrap', category: 'View', run: () => updateSetting('editor.wordWrap', setting<string>('editor.wordWrap') === 'off' ? 'on' : 'off') },
        { id: 'workbench.action.zoomIn', title: 'Zoom In', category: 'View', run: () => setZoom(setting<number>('window.zoomLevel') + 1) },
        { id: 'workbench.action.zoomOut', title: 'Zoom Out', category: 'View', run: () => setZoom(setting<number>('window.zoomLevel') - 1) },
        { id: 'workbench.action.zoomReset', title: 'Reset Zoom', category: 'View', run: () => setZoom(0) },
        { id: 'workbench.action.selectTheme', title: 'Color Theme', category: 'Preferences', run: selectTheme },
    ];
}

async function moveViewPicker() {
    const view = await showQuickPick({
        placeholder: 'Select a View to Move',
        items: allViews().map((v) => ({ label: v.title, icon: v.icon, id: v.id })),
    });
    if (!view) return;
    const current = viewPlacement(view.id);
    const target = await showQuickPick({
        placeholder: `Select Destination for '${view.label}'`,
        items: moveTargets(view.id)
            .filter((t) => t.group !== current?.container && t.group !== current?.location)
            .map((t) => ({ label: t.label, group: t.group })),
    });
    if (target) moveViewTo(view.id, target.group);
}

function layoutCommands(): Command[] {
    const panel = (position: PanelPosition, title: string): Command => ({ id: `workbench.action.positionPanel${position[0].toUpperCase()}${position.slice(1)}`, title, category: 'View', run: () => setPanelPosition(position) });
    return [
        { id: 'workbench.action.toggleAuxiliaryBar', title: 'Toggle Secondary Side Bar Visibility', category: 'View', run: toggleAuxiliaryBar },
        { id: 'workbench.action.closeAuxiliaryBar', title: 'Hide Secondary Side Bar', category: 'View', run: () => setLayout({ auxiliaryBarVisible: false }) },
        { id: 'workbench.action.toggleSidebarPosition', title: 'Toggle Primary Side Bar Position', category: 'View', run: () => setSidebarPosition(sidebarOnRight() ? 'left' : 'right') },
        { id: 'workbench.action.moveSideBarLeft', title: 'Move Primary Side Bar Left', category: 'View', run: () => setSidebarPosition('left') },
        { id: 'workbench.action.moveSideBarRight', title: 'Move Primary Side Bar Right', category: 'View', run: () => setSidebarPosition('right') },
        panel('bottom', 'Move Panel To Bottom'),
        panel('top', 'Move Panel To Top'),
        panel('left', 'Move Panel Left'),
        panel('right', 'Move Panel Right'),
        { id: 'workbench.action.moveView', title: 'Move View', category: 'View', run: moveViewPicker },
        { id: 'workbench.action.newViewContainer', title: 'New View Container...', category: 'View', run: () => newViewContainer() },
        { id: 'workbench.action.resetViewLocations', title: 'Reset View Locations', category: 'View', run: resetViewLocations },
    ];
}

function fileCommands(): Command[] {
    return [
        { id: 'workbench.action.files.save', title: 'Save', category: 'File', run: save },
        { id: 'workbench.action.files.saveAs', title: 'Save As...', category: 'File', run: saveAs },
        { id: 'workbench.action.files.saveAll', title: 'Save All', category: 'File', run: saveAllDocuments },
        {
            id: 'workbench.action.files.revert',
            title: 'Revert File',
            category: 'File',
            run: () => {
                const input = activeInput();
                if (input?.kind === 'file') void revertDocument(input.path);
            },
        },
        { id: 'workbench.action.files.newUntitledFile', title: 'New Untitled Text File', category: 'File', run: () => newUntitledFile() },
        {
            id: 'workbench.action.files.openFolder',
            title: 'Open Folder...',
            category: 'File',
            run: async () => {
                const folder = await pickFolder();
                if (folder) await switchWorkspace(folder);
            },
        },
        { id: 'workbench.action.openRecent', title: 'Open Recent...', category: 'File', run: openRecent },
        { id: 'workbench.action.closeFolder', title: 'Close Folder', category: 'Workspaces', run: () => switchWorkspace(null) },
        { id: 'workbench.action.newWindow', title: 'New Window', run: () => openFolderInNewWindow(null) },
        { id: 'workbench.action.closeWindow', title: 'Close Window', run: () => (isDesktop ? desktop().Window.Close() : window.close()) },
        { id: 'workbench.action.reloadWindow', title: 'Reload Window', category: 'Developer', run: () => location.reload() },
        { id: 'workbench.action.showStartupPerformance', title: 'Startup Performance', category: 'Developer', run: () => newUntitledFile('markdown', startupReport()) },
        {
            id: 'workbench.files.action.compareFiles',
            title: 'Compare Files',
            palette: false,
            run: (left: string, right: string) => executeCommand('vscode.diff', left, right),
        },
        {
            id: 'workbench.files.action.compareWithSaved',
            title: 'Compare Active File with Saved',
            category: 'File',
            run: async () => {
                const input = activeInput();
                if (input?.kind !== 'file' || isUntitled(input.path)) return;
                const saved = await call<{ content: string }>('fs.readFile', { path: input.path });
                await openEditor(diffInput(`${basename(input.path)} (Saved vs Editor)`, { type: 'text', content: saved.content, name: input.path }, { type: 'file', path: input.path }, { path: input.path }));
            },
        },
    ];
}

function editorCommands(): Command[] {
    return [
        {
            id: 'workbench.action.closeActiveEditor',
            title: 'Close Editor',
            category: 'View',
            run: () => {
                const group = activeGroup();
                if (group.activeId) void closeEditor(group.id, group.activeId);
                else if (editorState.groups.length > 1) void closeEditors(group.id, () => true);
            },
        },
        { id: 'workbench.action.closeEditorsInGroup', title: 'Close All Editors in Group', category: 'View', run: () => closeEditors(activeGroup().id, () => true) },
        { id: 'workbench.action.closeAllEditors', title: 'Close All Editors', category: 'View', run: closeAllEditors },
        { id: 'workbench.action.closeOtherEditors', title: 'Close Other Editors in Group', category: 'View', run: () => closeEditors(activeGroup().id, (i) => i.id !== activeGroup().activeId) },
        { id: 'workbench.action.reopenClosedEditor', title: 'Reopen Closed Editor', category: 'View', run: reopenClosedEditor },
        { id: 'workbench.action.splitEditor', title: 'Split Editor', category: 'View', run: () => splitGroup() },
        { id: 'workbench.action.focusFirstEditorGroup', title: 'Focus First Editor Group', category: 'View', run: () => focusGroupAt(0) },
        { id: 'workbench.action.focusSecondEditorGroup', title: 'Focus Second Editor Group', category: 'View', run: () => focusGroupAt(1) },
        { id: 'workbench.action.focusThirdEditorGroup', title: 'Focus Third Editor Group', category: 'View', run: () => focusGroupAt(2) },
        { id: 'workbench.action.nextEditor', title: 'Open Next Editor', category: 'View', run: () => cycleEditor(1) },
        { id: 'workbench.action.previousEditor', title: 'Open Previous Editor', category: 'View', run: () => cycleEditor(-1) },
        ...Array.from({ length: 9 }, (_, i) => ({ id: `workbench.action.openEditorAtIndex${i + 1}`, title: `Open Editor at Index ${i + 1}`, category: 'View', run: () => openEditorAtIndex(i) })),
        { id: 'workbench.action.lastEditorInGroup', title: 'Open Last Editor in Group', category: 'View', run: () => openEditorAtIndex(-1) },
        { id: 'workbench.action.quickOpenNavigateNextInEditorPicker', title: 'Navigate Next in Editor Picker', palette: false, run: () => editorPicker(1) },
        { id: 'workbench.action.quickOpenNavigatePreviousInEditorPicker', title: 'Navigate Previous in Editor Picker', palette: false, run: () => editorPicker(-1) },
        { id: 'workbench.action.showAllEditors', title: 'Show All Editors By Most Recently Used', category: 'View', run: () => editorPicker(0) },
        { id: 'workbench.action.navigateBack', title: 'Go Back', category: 'Go', run: () => navigate('back') },
        { id: 'workbench.action.navigateForward', title: 'Go Forward', category: 'Go', run: () => navigate('forward') },
        { id: 'workbench.action.editor.changeLanguageMode', title: 'Change Language Mode', run: changeLanguageMode },
        {
            id: 'vscode.diff',
            title: 'Compare',
            palette: false,
            run: async (left: unknown, right: unknown, title?: unknown) => {
                const original = diffSide(left);
                const modified = diffSide(right);
                const label = typeof title === 'string' ? title : `${basename(diffSidePath(original))} vs ${basename(diffSidePath(modified))}`;
                await openEditor(diffInput(label, original, modified, { path: diffSidePath(modified) }));
            },
        },
    ];
}

function quickCommands(): Command[] {
    return [
        { id: 'workbench.action.showCommands', title: 'Show All Commands', palette: false, run: () => openQuickAccess('>') },
        { id: 'workbench.action.quickOpen', title: 'Go to File...', palette: false, run: (prefix?: string) => openQuickAccess(typeof prefix === 'string' ? prefix : '') },
        { id: 'workbench.action.gotoLine', title: 'Go to Line/Column...', category: 'Go', run: () => openQuickAccess(':') },
        { id: 'workbench.action.gotoSymbol', title: 'Go to Symbol in Editor...', category: 'Go', run: () => executeCommand('editor.action.quickOutline') },
        { id: 'workbench.action.showAllSymbols', title: 'Go to Symbol in Workspace...', category: 'Go', run: () => openQuickAccess('#') },
        { id: 'workbench.action.searchEverywhere', title: 'Search Everywhere', category: 'Go', run: () => openSearchEverywhere() },
        { id: 'workbench.action.openRecentFile', title: 'Recent Files', category: 'Go', run: openRecentFiles },
    ];
}

function preferenceCommands(): Command[] {
    return [
        { id: 'workbench.action.openSettings', title: 'Open User Settings (JSON)', category: 'Preferences', run: () => openConfigFile(userSettingsFile()) },
        { id: 'workbench.action.openSettingsJson', title: 'Open User Settings (JSON)', category: 'Preferences', palette: false, run: () => openConfigFile(userSettingsFile()) },
        { id: 'workbench.action.openGlobalKeybindings', title: 'Open Keyboard Shortcuts (JSON)', category: 'Preferences', run: () => openConfigFile(userKeybindingsFile()) },
        {
            id: 'workbench.action.openWorkspaceSettings',
            title: 'Open Workspace Settings (JSON)',
            category: 'Preferences',
            run: async () => {
                const root = workspaceRoot();
                if (!root) return;
                const path = `${root}/.vscode/settings.json`;
                if (!(await call('fs.stat', { path }))) await call('fs.writeFile', { path, content: '{\n}\n' });
                await openFile(path);
            },
        },
        {
            id: 'workbench.action.openDefaultSettings',
            title: 'Open Default Settings (JSON)',
            category: 'Preferences',
            run: () => newUntitledFile('json', `${JSON.stringify(Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v.default])), null, 4)}\n`),
        },
        {
            id: 'workbench.action.importVSCodeSettings',
            title: 'Import Settings and Keybindings from VS Code',
            category: 'Preferences',
            run: async () => {
                const settings = await importVsCodeConfig('settings.json');
                const keybindings = await importVsCodeConfig('keybindings.json');
                notify.info(settings || keybindings ? 'Imported VS Code settings and keybindings.' : 'No VS Code configuration found.');
            },
        },
        { id: 'workbench.action.openRepository', title: 'Open Tiny VSC Repository on GitHub', category: 'Help', run: () => call('fs.openExternal', { target: 'https://github.com/SKevo18/tiny-vsc' }) },
    ];
}

export function registerWorkbenchCommands(): void {
    registerCommands([...quickCommands(), ...fileCommands(), ...editorCommands(), ...viewCommands(), ...layoutCommands(), ...preferenceCommands()]);
    createRoot(() => {
        createEffect(
            on([activeInput, workspace], ([input, ws]) => {
                if (input?.kind === 'file') noteRecentFile(input.path);
                const name = input ? inputTitle(input) : '';
                const title = [name, ws?.name].filter(Boolean).join(' - ') || 'Tiny VSC';
                document.title = title;
                if (isDesktop) void desktop().Window.SetTitle(title);
            }),
        );
    });
}
