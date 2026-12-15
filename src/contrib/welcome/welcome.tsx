import { createEffect, createRoot, For, on, Show } from 'solid-js';
import { newUntitledFile, openEditor, pageInput } from '@/editor/editors';
import { registerPage } from '@/editor/pages';
import { executeCommand, getCommand, registerCommands } from '@/lib/commands';
import { keybindingFor } from '@/lib/keybindings';
import { basename, dirname, tildify } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { setting, updateSetting } from '@/lib/settings';
import { layout } from '@/workbench/layout';
import { Codicon, KeybindingLabel } from '@/workbench/ui';
import { openRecentFolder, recentFolders } from '@/workbench/recent';
import { workspaceRoot } from '@/workspace';

interface StartAction {
    icon: string;
    label: string;
    run: () => unknown;
    /** The command the action runs, so the entry hides when the extension that registers it is disabled. */
    command?: string;
}

const commandAction = (icon: string, label: string, command: string): StartAction => ({ icon, label, command, run: () => executeCommand(command) });

const START: StartAction[] = [
    { icon: 'new-file', label: 'New File...', run: () => newUntitledFile() },
    commandAction('folder-opened', 'Open Folder...', 'workbench.action.files.openFolder'),
    commandAction('source-control', 'Clone Git Repository...', 'git.clone'),
    commandAction('note', 'New Scratch File...', 'scratch.new'),
];

const FEATURES: { label: string; command?: string; keys?: string }[] = [
    { label: 'Search Everywhere', keys: 'Shift Shift' },
    { label: 'Show All Commands', command: 'workbench.action.showCommands' },
    { label: 'Go to File', command: 'workbench.action.quickOpen' },
    { label: 'Recent Files', command: 'workbench.action.openRecentFile' },
    { label: 'Find in Files', command: 'workbench.action.findInFiles' },
    { label: 'Toggle Terminal', command: 'workbench.action.terminal.toggleTerminal' },
    { label: 'Commit Graph', command: 'git.showGraph' },
    { label: 'Local History', command: 'localHistory.show' },
    { label: 'Toggle Bookmark', command: 'bookmarks.toggle' },
    { label: 'Settings', command: 'workbench.action.openSettings' },
    { label: 'Keyboard Shortcuts', command: 'workbench.action.openGlobalKeybindings' },
];

function RecentList() {
    const home = appInfo().home;
    return (
        <Show
            when={recentFolders().length > 0}
            fallback={!recentFolders.loading && <p class="welcome-muted">You have no recent folders. Open a folder to start.</p>}
        >
            <ul class="welcome-recent">
                <For each={recentFolders().slice(0, 8)}>
                    {(path) => (
                        <li>
                            <button type="button" class="welcome-link" onClick={(e) => openRecentFolder(path, e.metaKey || e.ctrlKey)} title={path}>
                                {basename(path)}
                            </button>
                            <span class="welcome-path">{tildify(dirname(path), home)}</span>
                        </li>
                    )}
                </For>
            </ul>
            <button type="button" class="welcome-link welcome-more" onClick={() => void executeCommand('workbench.action.openRecent')}>
                More...
            </button>
        </Show>
    );
}

function WelcomePage() {
    return (
        <div class="welcome-page">
            <div class="welcome-content">
                <header class="welcome-header">
                    <img src="/logo.svg" alt="" class="welcome-logo" />
                    <div>
                        <h1>Tiny VSC</h1>
                        <p class="welcome-muted">Editing with the tools you already know</p>
                    </div>
                </header>
                <div class="welcome-columns">
                    <div>
                        <h2>Start</h2>
                        <ul class="welcome-start">
                            <For each={START.filter((action) => !action.command || getCommand(action.command))}>
                                {(action) => (
                                    <li>
                                        <button type="button" class="welcome-link" onClick={() => void action.run()}>
                                            <Codicon name={action.icon} />
                                            {action.label}
                                        </button>
                                    </li>
                                )}
                            </For>
                        </ul>
                        <h2>Recent</h2>
                        <RecentList />
                    </div>
                    <div>
                        <h2>Shortcuts</h2>
                        <ul class="welcome-features">
                            <For each={FEATURES.filter((feature) => !feature.command || getCommand(feature.command))}>
                                {(feature) => (
                                    <li>
                                        <button type="button" class="welcome-link" disabled={!feature.command} onClick={() => feature.command && void executeCommand(feature.command)}>
                                            {feature.label}
                                        </button>
                                        <KeybindingLabel keys={feature.keys ?? (feature.command ? keybindingFor(feature.command) : undefined)} />
                                    </li>
                                )}
                            </For>
                        </ul>
                    </div>
                </div>
                <label class="welcome-startup">
                    <input
                        type="checkbox"
                        checked={setting<string>('workbench.startupEditor') === 'welcomePage'}
                        onChange={(e) => void updateSetting('workbench.startupEditor', e.currentTarget.checked ? 'welcomePage' : 'none')}
                    />
                    Show welcome page on startup
                </label>
            </div>
        </div>
    );
}

function showWelcome() {
    return openEditor(pageInput('welcome', 'Welcome', {}, 'home'));
}

/** Welcome page with start actions, recent folders and the main shortcuts. */
export function registerWelcome(): void {
    registerPage('welcome', WelcomePage);
    registerCommands([{ id: 'workbench.action.showWelcome', title: 'Welcome', category: 'Help', icon: 'home', run: showWelcome }]);
    // The layout loads once boot has settled on a folder, so its first change is the moment to decide.
    createRoot((dispose) => {
        createEffect(
            on(
                layout,
                () => {
                    dispose();
                    if (!workspaceRoot() && setting<string>('workbench.startupEditor') === 'welcomePage') void showWelcome();
                },
                { defer: true },
            ),
        );
    });
}
