import './extensions.css';
import { registerPage } from '../../editor/pages';
import { registerCommands } from '../../lib/commands';
import { nativeFileDialog } from '../../lib/fileDialogs';
import { errorMessage, pluralize } from '../../lib/format';
import { registerDefaultKeybindings } from '../../lib/keybindings';
import { isDesktop } from '../../lib/rpc';
import { showSidebarView } from '../../workbench/layout';
import { notify, withProgress } from '../../workbench/notifications';
import { showInputBox, showQuickPickMany } from '../../workbench/quickinput';
import { registerSidebarView } from '../../workbench/views';
import { compatibility, installFromFolder, installVsix, vscodeInstalledExtensions } from '../management';
import { getExtension, restartExtensionHosts } from '../registry';
import { ExtensionPage } from './ExtensionPage';
import { ExtensionsView } from './ExtensionsView';
import { installOpenVsx } from './model';
import { attentionCount, attentionTooltip, checkForUpdates, scheduleUpdateChecks, updateAllExtensions, updatableExtensions } from './updates';

const KIND_NOTES = {
    declarative: 'Declarative, runs in Tiny VSC',
    web: 'Web, runs in the web extension host',
    node: 'Node, needs the system Node.js',
} as const;

async function installExtension(id?: unknown) {
    const value =
        typeof id === 'string'
            ? id
            : await showInputBox({
                  prompt: 'Open VSX extension id',
                  placeholder: 'publisher.name, like dracula-theme.theme-dracula',
                  validate: (text) => (/^[\w-]+\.[\w.-]+(@[\w.-]+)?$/.test(text.trim()) ? undefined : 'Use publisher.name'),
              });
    if (!value) return;
    const [full, version] = value.trim().split('@');
    const dot = full.indexOf('.');
    await installOpenVsx(full.slice(0, dot), full.slice(dot + 1), version);
}

async function pickVsix(): Promise<string | undefined> {
    if (isDesktop) {
        return (await nativeFileDialog('open', { title: 'Install from VSIX', filters: { 'VS Code Extension': ['vsix'] } }))?.[0];
    }
    return showInputBox({ prompt: 'Path of a .vsix file', placeholder: '/path/to/extension.vsix' });
}

async function installFromVsixFile(path?: unknown) {
    const file = typeof path === 'string' ? path : await pickVsix();
    if (!file) return;
    try {
        const installed = await withProgress('Installing extension from VSIX', () => installVsix(file));
        notify.info(`Installed ${installed.manifest.displayName ?? installed.id} ${installed.manifest.version}.`);
    } catch (err) {
        notify.error(`Cannot install ${file}: ${errorMessage(err)}`);
    }
}

/** Copies extensions from VS Code's extensions folder. Declarative ones are preselected since they work fully. */
async function importFromVsCode(ids?: unknown) {
    const available = await vscodeInstalledExtensions();
    if (available.length === 0) {
        notify.info('No VS Code extensions found in ~/.vscode/extensions.');
        return;
    }
    const wanted = Array.isArray(ids) ? new Set(ids.map((id) => String(id).toLowerCase())) : undefined;
    const items = available.map((extension) => {
        const kind = compatibility(extension.manifest);
        const installed = getExtension(extension.id);
        return {
            label: extension.manifest.displayName ?? extension.manifest.name,
            description: `${extension.id} ${extension.manifest.version}`,
            detail: installed ? `${KIND_NOTES[kind]}. Installed ${installed.manifest.version}` : KIND_NOTES[kind],
            picked: wanted ? wanted.has(extension.id) : kind === 'declarative' && !installed,
            extension,
        };
    });
    const picked = wanted ? items.filter((item) => item.picked) : await showQuickPickMany({ title: 'Import Extensions from VS Code', placeholder: 'Select the extensions to copy into Tiny VSC', items, matchOnDescription: true });
    if (!picked?.length) return;
    const failures: string[] = [];
    await withProgress('Importing VS Code extensions', async (report) => {
        for (const item of picked) {
            report(item.label);
            await installFromFolder(item.extension.path).catch((err: unknown) => failures.push(`${item.extension.id}: ${errorMessage(err)}`));
        }
    });
    const imported = picked.length - failures.length;
    if (imported) notify.info(`Imported ${pluralize(imported, 'extension')} from VS Code.`);
    if (failures.length) notify.error(`Cannot import ${failures.join(', ')}`);
}

export function registerExtensionsView(): void {
    registerSidebarView({
        id: 'extensions',
        title: 'Extensions',
        icon: 'extensions',
        order: 40,
        component: ExtensionsView,
        command: 'workbench.view.extensions',
        badge: () => attentionCount() || undefined,
        badgeTooltip: attentionTooltip,
        actions: [
            { icon: 'cloud-download', title: 'Update All Extensions', run: () => void updateAllExtensions(), hidden: () => updatableExtensions().length === 0 },
            { icon: 'desktop-download', title: 'Import Extensions from VS Code', run: () => void importFromVsCode() },
            { icon: 'package', title: 'Install from VSIX', run: () => void installFromVsixFile() },
        ],
    });
    registerPage('extension', ExtensionPage);
    registerCommands([
        { id: 'workbench.view.extensions', title: 'Show Extensions', category: 'View', run: () => showSidebarView('extensions') },
        { id: 'workbench.extensions.installExtension', title: 'Install Extension from Open VSX', category: 'Extensions', run: (id?: unknown) => installExtension(id) },
        { id: 'workbench.extensions.action.installVSIX', title: 'Install from VSIX', category: 'Extensions', run: (path?: unknown) => installFromVsixFile(path) },
        { id: 'tiny-vsc.extensions.importFromVSCode', title: 'Import Extensions from VS Code', category: 'Extensions', run: (ids?: unknown) => importFromVsCode(ids) },
        { id: 'workbench.action.restartExtensionHost', title: 'Restart Extension Host', category: 'Developer', run: () => withProgress('Restarting extensions', () => restartExtensionHosts()) },
        { id: 'workbench.extensions.action.checkForUpdates', title: 'Check for Extension Updates', category: 'Extensions', run: () => checkForUpdates(true) },
        { id: 'workbench.extensions.action.updateAllExtensions', title: 'Update All Extensions', category: 'Extensions', run: () => updateAllExtensions() },
    ]);
    registerDefaultKeybindings([{ key: 'mod+shift+x', command: 'workbench.view.extensions' }]);
    scheduleUpdateChecks();
}
