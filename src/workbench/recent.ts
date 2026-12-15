import { createEffect, createResource, createRoot } from 'solid-js';
import { openFile } from '../editor/editors';
import { executeCommand, registerCommand } from '../lib/commands';
import { basename, relative, tildify } from '../lib/paths';
import { appInfo, isMac } from '../lib/platform';
import { call, isDesktop, onWindowEvent, windowCommand } from '../lib/rpc';
import { clearRecentFiles, recentFiles } from '../quickaccess/providers';
import { currentTheme } from '../theme/theme';
import { openFolderInNewWindow, recentWorkspaces, switchWorkspace, workspaceRoot } from '../workspace';
import type { MenuItem } from './contextmenu';

const MENU_FOLDERS = 10;
const MENU_FILES = 10;
const BACKGROUND_KEY = 'tiny-vsc.background';

const [recentFolders, { refetch: refreshRecentFolders }] = createRoot(() =>
    createResource(() => workspaceRoot() ?? '', recentWorkspaces, { initialValue: [] }),
);
export { recentFolders };

function homeDir(): string | null {
    try {
        return appInfo().home;
    } catch (err) {
        // The menu can open before app info loads. Paths then show without the tilde.
        console.debug('app info not loaded yet', err);
        return null;
    }
}

/** Opens a recent folder in this window, or in a new one when asked, like VS Code. */
export function openRecentFolder(path: string, newWindow = false): void {
    if (newWindow) void openFolderInNewWindow(path);
    else void switchWorkspace(path);
}

async function clearRecentlyOpened(): Promise<void> {
    await call('store.set', { key: 'recentWorkspaces', value: [] });
    clearRecentFiles();
    await refreshRecentFolders();
}

/** Entries of the File > Open Recent submenu of the custom menu bar. */
export function openRecentItems(): MenuItem[] {
    const home = homeDir();
    const root = workspaceRoot();
    const items: MenuItem[] = [];
    for (const path of recentFolders().slice(0, MENU_FOLDERS)) {
        items.push({ label: tildify(path, home), icon: 'folder', title: path, run: () => openRecentFolder(path) });
    }
    if (items.length > 0 && recentFiles().length > 0) items.push({ separator: true });
    for (const path of recentFiles().slice(0, MENU_FILES)) {
        const label = (root && relative(root, path)) ?? tildify(path, home);
        items.push({ label, fileIcon: basename(path), title: path, run: () => openFile(path) });
    }
    if (items.length > 0) items.push({ separator: true });
    items.push({ label: 'More...', run: () => executeCommand('workbench.action.openRecent') }, { label: 'Clear Recently Opened', disabled: items.length === 0, run: clearRecentlyOpened });
    return items;
}

interface RecentMenuEvent {
    kind: 'folder' | 'file';
    path: string;
}

/** Keeps the native macOS Open Recent submenu and the window background in sync with the frontend. */
function syncNativeShell(): void {
    createEffect(() => {
        const background = currentTheme().colors['editor.background'] ?? '#1e1e1e';
        localStorage.setItem(BACKGROUND_KEY, background);
        if (isDesktop) void windowCommand('set_window_background', { color: background });
    });
    window.addEventListener('focus', () => void refreshRecentFolders());
    if (!isDesktop || !isMac) return;
    createEffect(() => {
        if (recentFolders.loading) return;
        const root = workspaceRoot();
        const home = homeDir();
        const files = recentFiles().slice(0, MENU_FILES).map((path) => ({ path, label: (root && relative(root, path)) ?? path }));
        const folders = recentFolders().slice(0, MENU_FOLDERS).map((path) => ({ path, label: tildify(path, home) }));
        void windowCommand('set_recent_menu', { folders, files });
    });
    onWindowEvent<RecentMenuEvent>('menu:recent', ({ kind, path }) => {
        if (kind === 'folder') openRecentFolder(path);
        else void openFile(path);
    });
}

createRoot(syncNativeShell);

registerCommand({ id: 'workbench.action.clearRecentFiles', title: 'Clear Recently Opened', category: 'File', run: clearRecentlyOpened });
