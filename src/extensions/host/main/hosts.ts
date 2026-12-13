import { createSignal } from 'solid-js';
import { isMac, appInfo } from '../../../lib/platform';
import { fileUri, join } from '../../../lib/paths';
import { isDesktop, RpcError } from '../../../lib/rpc';
import { loadState, saveState } from '../../../lib/storage';
import { workspace } from '../../../workspace';
import { compatibility } from '../../management';
import { extensions, type ExtensionDescription, reportHostExit } from '../../registry';
import type { ActivateDto, ExtensionInfo, InitData } from '../dto';
import { HostConnection, startNodeHost, startWorkerHost } from './connection';
import { configurationSnapshot } from './configuration';
import { webviewRoot } from './webview';

type Installer = (connection: HostConnection) => void;

const installers: Installer[] = [];
const startedListeners: Installer[] = [];
const [connections, setConnections] = createSignal<readonly HostConnection[]>([]);
let nodeHost: Promise<HostConnection> | undefined;
const workers = new Map<string, Promise<HostConnection>>();

/** Registers RPC handlers that every new host gets before it starts. */
export function onHostCreated(installer: Installer): void {
    installers.push(installer);
}

/** Runs after a host received `$init`, for state like open documents it needs right away. */
export function onHostStarted(listener: Installer): void {
    startedListeners.push(listener);
}

/** Hosts that are running. Reactive. */
export function liveConnections(): readonly HostConnection[] {
    return connections();
}

export function connectionOf(extensionId: string): HostConnection | undefined {
    return connections().find((c) => c.extensions.has(extensionId));
}

export function userExtensions(): ExtensionDescription[] {
    return extensions().filter((e) => e.kind === 'user');
}

function hash(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16);
}

function info(extension: ExtensionDescription): ExtensionInfo {
    return { id: extension.id, path: extension.path, manifest: extension.manifest };
}

async function initData(): Promise<InitData> {
    const app = appInfo();
    const root = workspace();
    return {
        platform: app.platform,
        appName: 'Tiny VSC',
        appRoot: app.dataDir,
        dataDir: app.dataDir,
        version: app.version,
        language: navigator.language.split('-')[0] || 'en',
        machineId: await machineId(),
        sessionId: crypto.randomUUID(),
        shell: isMac ? '/bin/zsh' : app.platform === 'windows' ? 'powershell.exe' : '/bin/bash',
        uiKind: isDesktop ? 1 : 2,
        workspaceFolders: root ? [{ uri: fileUri(root.root), name: root.name }] : [],
        configuration: await configurationSnapshot(),
        extensions: userExtensions().map(info),
        colorThemeKind: document.body.classList.contains('vs') ? 1 : 2,
        webviewRoot: webviewRoot(),
    };
}

let cachedMachineId: string | undefined;

async function machineId(): Promise<string> {
    const id = cachedMachineId ?? (await loadState<string | null>('exthost.machineId', null)) ?? crypto.randomUUID().replaceAll('-', '');
    cachedMachineId = id;
    saveState('exthost.machineId', id);
    return id;
}

async function boot(connection: HostConnection): Promise<HostConnection> {
    for (const install of installers) install(connection);
    connection.onDispose(() => {
        setConnections((list) => list.filter((c) => c !== connection));
        if (!connection.disposed && connection.extensions.size > 0) reportHostExit([...connection.extensions], connection.exited ?? 'The extension host exited');
    });
    await connection.start(await initData());
    setConnections((list) => [...list, connection]);
    for (const listener of startedListeners) listener(connection);
    return connection;
}

/** Boots a host into its slot and frees the slot when the host exits, so the next activation starts a new one. */
function claimSlot(starting: Promise<HostConnection>, release: (pending: Promise<HostConnection>) => void): Promise<HostConnection> {
    const pending = starting.then(boot);
    void pending.then(
        (connection) => connection.onDispose(() => release(pending)),
        () => release(pending),
    );
    return pending;
}

/** Set once the Node host cannot start because Node is not installed, so extensions with a `browser` entry use it. */
let nodeMissing = false;

/**
 * The host an extension runs in. Like VS Code desktop, an extension with a `main` entry shares the Node process,
 * and browser-only extensions get a worker each.
 */
function hostFor(extension: ExtensionDescription): Promise<HostConnection> {
    if (compatibility(extension.manifest) === 'web' || (nodeMissing && extension.manifest.browser)) {
        let pending = workers.get(extension.id);
        if (!pending) {
            pending = claimSlot(startWorkerHost(extension), (done) => {
                if (workers.get(extension.id) === done) workers.delete(extension.id);
            });
            workers.set(extension.id, pending);
        }
        return pending;
    }
    nodeHost ??= claimSlot(startNodeHost(workspace()?.root ?? appInfo().home ?? appInfo().dataDir), (done) => {
        if (nodeHost === done) nodeHost = undefined;
    });
    return nodeHost;
}

async function activateDto(extension: ExtensionDescription, reason: string): Promise<ActivateDto> {
    const app = appInfo();
    const root = workspace()?.root;
    const workspaceKey = root ? hash(root) : undefined;
    return {
        id: extension.id,
        info: info(extension),
        reason,
        globalState: await loadState(`exthost.globalState.${extension.id}`, {}),
        workspaceState: workspaceKey ? await loadState(`exthost.workspaceState.${workspaceKey}.${extension.id}`, {}) : {},
        secrets: await loadState(`exthost.secrets.${extension.id}`, {}),
        storagePath: workspaceKey ? join(app.dataDir, 'exthost', 'workspaceStorage', workspaceKey, extension.id) : undefined,
        globalStoragePath: join(app.dataDir, 'exthost', 'globalStorage', extension.id),
        logPath: join(app.dataDir, 'exthost', 'logs', extension.id),
    };
}

/** Starts an extension's host if needed and runs its `activate`. */
export async function activateInHost(extension: ExtensionDescription, reason: string): Promise<void> {
    let connection: HostConnection;
    try {
        connection = await hostFor(extension);
    } catch (err) {
        if (nodeMissing || !extension.manifest.browser || !(err instanceof RpcError && err.code === 'notInstalled')) throw err;
        nodeMissing = true;
        connection = await hostFor(extension);
    }
    if (connection.exited) throw new Error(connection.exited);
    connection.extensions.add(extension.id);
    await connection.rpc.request('$activate', await activateDto(extension, reason));
}

const DEACTIVATE_TIMEOUT_MS = 3000;

/** Lets the extensions of a host run `deactivate`, then stops the host and drops what it registered in the window. */
async function shutDown(pending: Promise<HostConnection> | undefined): Promise<void> {
    const connection = await pending?.catch(() => undefined);
    if (!connection || connection.exited) {
        connection?.dispose();
        return;
    }
    const deactivated = connection.rpc.request('$deactivate').catch((err: unknown) => console.debug('deactivate failed', err));
    await Promise.race([deactivated, new Promise((resolve) => setTimeout(resolve, DEACTIVATE_TIMEOUT_MS))]);
    connection.dispose();
}

/**
 * Stops an extension's code. A web extension's worker stops on its own. The shared Node host only stops
 * when nothing else runs in it, otherwise this resolves false and the host has to restart.
 */
export async function stopInHost(extension: ExtensionDescription): Promise<boolean> {
    if (workers.has(extension.id)) {
        const pending = workers.get(extension.id);
        workers.delete(extension.id);
        await shutDown(pending);
        return true;
    }
    const pending = nodeHost;
    const node = await pending?.catch(() => undefined);
    if (!node || node.exited || !node.extensions.has(extension.id)) return true;
    if (node.extensions.size > 1) return false;
    if (nodeHost === pending) nodeHost = undefined;
    await shutDown(pending);
    return true;
}

/** Stops every extension host. The next activation starts fresh ones. */
export async function stopAllHosts(): Promise<void> {
    const pending = [nodeHost, ...workers.values()];
    nodeHost = undefined;
    workers.clear();
    await Promise.all(pending.map(shutDown));
}

/** The storage key of a Memento, matching {@link activateDto}. */
export function stateKey(scope: 'global' | 'workspace', extensionId: string): string | undefined {
    if (scope === 'global') return `exthost.globalState.${extensionId}`;
    const root = workspace()?.root;
    return root ? `exthost.workspaceState.${hash(root)}.${extensionId}` : undefined;
}
