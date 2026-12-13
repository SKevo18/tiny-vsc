import { executeCommand } from '../lib/commands';
import { keybindingFor } from '../lib/keybindings';
import type { MenuItem } from './contextmenu';
import { openRecentItems } from './recent';

type Entry = [command: string, label: string] | 'separator' | 'recent';

/** The application menu for Windows and Linux. macOS uses the native menu. */
const MENUS: [string, Entry[]][] = [
    [
        'File',
        [
            ['workbench.action.files.newUntitledFile', 'New Text File'],
            ['workbench.action.newWindow', 'New Window'],
            'separator',
            ['workbench.action.files.openFolder', 'Open Folder...'],
            'recent',
            'separator',
            ['workbench.action.files.save', 'Save'],
            ['workbench.action.files.saveAs', 'Save As...'],
            ['workbench.action.files.saveAll', 'Save All'],
            'separator',
            ['workbench.action.openSettings', 'Settings'],
            ['workbench.action.openGlobalKeybindings', 'Keyboard Shortcuts'],
            'separator',
            ['workbench.action.closeActiveEditor', 'Close Editor'],
            ['workbench.action.closeFolder', 'Close Folder'],
            ['workbench.action.closeWindow', 'Close Window'],
            'separator',
            ['workbench.action.quit', 'Exit'],
        ],
    ],
    [
        'Edit',
        [
            ['undo', 'Undo'],
            ['redo', 'Redo'],
            ['editor.action.selectAll', 'Select All'],
            'separator',
            ['actions.find', 'Find'],
            ['editor.action.startFindReplaceAction', 'Replace'],
            'separator',
            ['workbench.action.findInFiles', 'Find in Files'],
            ['workbench.action.replaceInFiles', 'Replace in Files'],
        ],
    ],
    [
        'View',
        [
            ['workbench.action.showCommands', 'Command Palette...'],
            ['workbench.action.searchEverywhere', 'Search Everywhere...'],
            'separator',
            ['workbench.view.explorer', 'Explorer'],
            ['workbench.view.search', 'Search'],
            ['workbench.view.scm', 'Source Control'],
            ['workbench.view.git', 'Git Repository'],
            ['workbench.view.github', 'GitHub'],
            'separator',
            ['workbench.actions.view.problems', 'Problems'],
            ['workbench.action.terminal.toggleTerminal', 'Terminal'],
            'separator',
            ['workbench.action.toggleSidebarVisibility', 'Toggle Primary Side Bar'],
            ['workbench.action.togglePanel', 'Toggle Panel'],
            ['workbench.action.toggleZenMode', 'Zen Mode'],
            'separator',
            ['workbench.action.zoomIn', 'Zoom In'],
            ['workbench.action.zoomOut', 'Zoom Out'],
            ['workbench.action.zoomReset', 'Reset Zoom'],
        ],
    ],
    [
        'Go',
        [
            ['workbench.action.navigateBack', 'Back'],
            ['workbench.action.navigateForward', 'Forward'],
            'separator',
            ['workbench.action.quickOpen', 'Go to File...'],
            ['workbench.action.gotoSymbol', 'Go to Symbol in Editor...'],
            ['workbench.action.showAllSymbols', 'Go to Symbol in Workspace...'],
            ['workbench.action.gotoLine', 'Go to Line/Column...'],
        ],
    ],
    [
        'Git',
        [
            ['git.commit', 'Commit'],
            ['git.push', 'Push'],
            ['git.pull', 'Pull'],
            ['git.sync', 'Sync'],
            ['git.fetch', 'Fetch'],
            'separator',
            ['git.checkout', 'Checkout Branch...'],
            ['git.branch', 'Create Branch...'],
            ['git.merge', 'Merge Branch...'],
            ['git.stash', 'Stash Changes'],
            'separator',
            ['git.showGraph', 'Commit Graph'],
            ['git.showInsights', 'Repository Insights'],
            ['github.createPullRequest', 'Create Pull Request...'],
        ],
    ],
    [
        'Terminal',
        [
            ['workbench.action.terminal.new', 'New Terminal'],
            ['workbench.action.terminal.split', 'Split Terminal'],
            'separator',
            ['workbench.action.tasks.runTask', 'Run Task...'],
        ],
    ],
    [
        'Help',
        [
            ['workbench.action.showWelcome', 'Welcome'],
            ['workbench.action.openRepository', 'Tiny VSC on GitHub'],
        ],
    ],
];

export function appMenuTitles(): string[] {
    return MENUS.map(([title]) => title);
}

/** Items of one top-level menu, with current keybinding labels. */
export function appMenuItems(title: string): MenuItem[] {
    const entries = MENUS.find(([name]) => name === title)?.[1] ?? [];
    return entries.map((entry): MenuItem => {
        if (entry === 'separator') return { separator: true };
        if (entry === 'recent') return { label: 'Open Recent', submenu: openRecentItems() };
        return { label: entry[1], keybinding: keybindingFor(entry[0]), run: () => executeCommand(entry[0]) };
    });
}
