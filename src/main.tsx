import '@vscode/codicons/dist/codicon.css';
import './styles/base.css';
import './styles/workbench.css';
import { createEffect, createRoot, on } from 'solid-js';
import { render } from 'solid-js/web';
import { applyZoom, registerWorkbenchCommands } from './commands/workbench';
import { installAutoSaveOnBlur } from './editor/documents';
import { restoreSession } from './editor/editors';
import { applyColorTheme, initHighlighting } from './editor/highlight';
import { registerLanguages } from './editor/languages';
import { registerEditorMenus } from './editor/editorMenus';
import { configureMonaco } from './editor/setup';
import { installEmmet } from './editor/emmet';
import { registerEditorStatusItems } from './editor/statusItems';
import { register as registerNotifications } from './contrib/notifications';
import { register as registerOutput } from './contrib/output';
import { register as registerPreferences } from './contrib/preferences';
import { register as registerSearch } from './contrib/search';
import { register as registerTerminal } from './contrib/terminal';
import { register as registerWelcome } from './contrib/welcome';
import { installContributionPoints } from './extensions/contributions';
import { registerExtensionHosts } from './extensions/host/main';
import { startExtensions } from './extensions/registry';
import { registerExtensionsView } from './extensions/view';
import { executeCommand, setCommandErrorReporter } from './lib/commands';
import { installFocusTracking } from './lib/context';
import { errorMessage } from './lib/format';
import { installKeybindings } from './lib/keybindings';
import { loadAppInfo } from './lib/platform';
import { desktopReady, isDesktop, onWindowEvent, windowCommand } from './lib/rpc';
import { saveState } from './lib/storage';
import { finishStartup, mark } from './lib/perf';
import { loadUserConfig, setting } from './lib/settings';
import { loadRecentFiles, openSearchEverywhere, registerQuickAccessProviders } from './quickaccess/providers';
import { installIconFont } from './theme/icons';
import { applyTheme } from './theme/theme';
import { registerExplorerCommands } from './views/explorer/actions';
import { registerExplorer } from './views/explorer/Explorer';
import { loadLayout } from './workbench/layout';
import { notify } from './workbench/notifications';
import { acceptOpenRequests, installDropGuard } from './workbench/externalFiles';
import { installLifecycle } from './workbench/lifecycle';
import { Workbench } from './workbench/Workbench';
import { initialFolder, isMainWindow, openedForFiles, openWorkspace, reindexWorkspace, workspaceRoot } from './workspace';

function registerCore() {
    setCommandErrorReporter((err, command) => notify.error(`${errorMessage(err)}`, { source: command }));
    registerWorkbenchCommands();
    registerExplorerCommands();
    registerQuickAccessProviders();
    registerEditorStatusItems();
    registerEditorMenus();
    registerExplorer();
    registerOutput();
    registerSearch();
    registerTerminal();
    registerPreferences();
    registerNotifications();
    registerWelcome();
    registerExtensionsView();
}

/** Re-applies settings that affect the whole window when they change. */
function watchSettings() {
    createRoot(() => {
        createEffect(
            on(
                () => setting<string>('workbench.colorTheme'),
                (name) => void applyColorTheme(name),
                { defer: true },
            ),
        );
        createEffect(on(() => setting<number>('window.zoomLevel'), applyZoom));
        createEffect(
            on(
                () => JSON.stringify([setting('files.exclude'), setting('search.exclude'), setting('search.useIgnoreFiles')]),
                () => void reindexWorkspace(),
                { defer: true },
            ),
        );
    });
}

async function boot() {
    mark('scripts');
    installDropGuard();
    installIconFont();
    const startupCommand = isDesktop ? await windowCommand<string>('ready') : '';
    await loadAppInfo();
    await loadUserConfig();
    mark('settings');
    const theme = applyTheme(setting<string>('workbench.colorTheme'));
    registerLanguages();
    configureMonaco();
    installEmmet();
    await initHighlighting(theme.syntax);
    mark('highlighter');
    installFocusTracking();
    installKeybindings(() => openSearchEverywhere());
    registerCore();
    installContributionPoints();
    registerExtensionHosts();
    mark('core');
    await startExtensions();
    mark('extensions');
    const folder = await initialFolder();
    if (folder) {
        try {
            await openWorkspace(folder);
        } catch (err) {
            notify.error(`Cannot open ${folder}: ${errorMessage(err)}`);
        }
    }
    mark('workspace');
    const root = workspaceRoot();
    await loadLayout(root);
    mark('layout');
    watchSettings();
    installAutoSaveOnBlur();
    const app = document.getElementById('app');
    if (!app) throw new Error('missing #app element');
    render(() => <Workbench />, app);
    mark('render');
    await restoreSession(root ?? undefined, isMainWindow(), openedForFiles());
    acceptOpenRequests(root ?? undefined);
    mark('editors');
    if (root) await loadRecentFiles(root);
    saveState('perf.lastBoot', finishStartup());
    if (startupCommand) void executeCommand(startupCommand);
}

installLifecycle();
const startup = Promise.resolve(desktopReady).then(boot);
onWindowEvent<string>('menu', (command) => void startup.then(() => executeCommand(command)));
startup.catch((err: unknown) => {
    console.error(err);
    document.body.textContent = `Tiny VSC failed to start: ${errorMessage(err)}`;
});
