import { createEffect, createRoot, createSignal, on } from 'solid-js';
import { openFile } from '../editor/editors';
import { executeCommand, registerCommand } from '../lib/commands';
import { basename, relative, tildify } from '../lib/paths';
import { appInfo, isMac } from '../lib/platform';
import { isDesktop, onWindowEvent, windowCommand } from '../lib/rpc';
import { saveState } from '../lib/storage';
import { clearRecentFiles, recentFiles } from '../quickaccess/providers';
import { currentTheme } from '../theme/theme';
import { openFolderInNewWindow, recentWorkspaces, switchWorkspace, workspace, workspaceRoot } from '../workspace';
import type { MenuItem } from './contextmenu';

const MENU_FOLDERS = 10;
const MENU_FILES = 10;
const BACKGROUND_KEY = 'tiny-vsc.background';

const [recentFolders, setRecentFolders] = createSignal<string[]>([]);

async function refreshRecentFolders(): Promise<void> {
    const root = workspaceRoot();
    const stored = await recentWorkspaces();
    setRecentFolders((root ? stored.filter((r) => r !== root) : stored).slice(0, MENU_FOLDERS));
}

const menuFiles = (): string[] => recentFiles().slice(0, MENU_FILES);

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

function clearRecentlyOpened(): void {
    const root = workspaceRoot();
    saveState('recentWorkspaces', root ? [root] : []);
    setRecentFolders([]);
    clearRecentFiles();
}

/** Entries of the File > Open Recent submenu of the custom menu bar. */
export function openRecentItems(): MenuItem[] {
    void refreshRecentFolders();
    const home = homeDir();
    const root = workspaceRoot();
    const folders = recentFolders().map((path): MenuItem => ({ label: tildify(path, home), icon: 'folder', title: path, run: () => openRecentFolder(path) }));
    const files = menuFiles().map((path): MenuItem => ({ label: root ? (relative(root, path) ?? tildify(path, home)) : tildify(path, home), fileIcon: basename(path), title: path, run: () => openFile(path) }));
    const items: MenuItem[] = [...folders];
    if (folders.length > 0 && files.length > 0) items.push({ separator: true });
    items.push(...files);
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
    createEffect(on(workspace, () => void refreshRecentFolders()));
    if (!isDesktop || !isMac) return;
    createEffect(() => {
        const root = workspaceRoot();
        const files = menuFiles().map((path) => ({ path, label: root ? (relative(root, path) ?? path) : path }));
        const folders = recentFolders().map((path) => ({ path, label: tildify(path, homeDir()) }));
        void windowCommand('set_recent_menu', { folders, files });
    });
    onWindowEvent<RecentMenuEvent>('menu:recent', ({ kind, path }) => {
        if (kind === 'folder') openRecentFolder(path);
        else void openFile(path);
    });
}

createRoot(syncNativeShell);

registerCommand({ id: 'workbench.action.clearRecentFiles', title: 'Clear Recently Opened', category: 'File', run: clearRecentlyOpened });
