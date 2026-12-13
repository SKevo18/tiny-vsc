import { createSignal } from 'solid-js';
import { clearOutput, showOutput } from '../../../contrib/output';
import { copyToClipboard, readClipboard } from '../../../lib/clipboard';
import { type FileDialogOptions, nativeFileDialog } from '../../../lib/fileDialogs';
import { call, isDesktop } from '../../../lib/rpc';
import { showDialog } from '../../../workbench/dialog';
import { notify, withProgress } from '../../../workbench/notifications';
import { closeQuickInput, filterItems, type QuickPickItem, showInputBox, showQuickPick, showQuickPickMany } from '../../../workbench/quickinput';
import { registerStatusItem, setStatusMessage } from '../../../workbench/statusbar';
import { getExtension } from '../../registry';
import type { InputBoxOptionsDto, QuickPickItemDto, QuickPickOptionsDto, StatusBarItemDto } from '../dto';
import { runCommandDto } from './commands';
import type { HostConnection } from './connection';
import { appendHostLog, appendRaw } from './log';
import { installTerminals } from './terminals';

const [ignored, setIgnored] = createSignal<ReadonlyMap<string, readonly string[]>>(new Map());

/** APIs an extension called that Tiny VSC accepted without doing anything. Reactive, for the Extensions view. */
export function ignoredApis(extensionId: string): readonly string[] {
    return ignored().get(extensionId) ?? [];
}

/** The display name of the extension that called, because one host runs many extensions. */
function extensionName(id: string): string {
    return getExtension(id)?.manifest.displayName ?? id;
}

interface MessageOptions {
    modal: boolean;
    detail?: string;
    extensionId: string;
}

async function showMessage(severity: 'info' | 'warning' | 'error', message: string, options: MessageOptions, items: string[]): Promise<number | null> {
    if (options.modal) {
        const result = await showDialog({ message, detail: options.detail, severity, buttons: items.length ? items : ['OK'], cancel: 'Cancel' });
        const index = result.button === undefined ? -1 : items.indexOf(result.button);
        return index === -1 ? null : index;
    }
    const show = severity === 'info' ? notify.info : severity === 'warning' ? notify.warn : notify.error;
    if (items.length === 0) {
        show(message, { source: extensionName(options.extensionId), detail: options.detail });
        return null;
    }
    const { promise, resolve } = Promise.withResolvers<number | null>();
    show(message, { source: extensionName(options.extensionId), detail: options.detail, actions: items.map((label, index) => ({ label, run: () => resolve(index) })) });
    return promise;
}

/** Tiny VSC items keep their index, and VS Code separators become the next item's group label. */
function toPickItems(items: QuickPickItemDto[]): (QuickPickItem & { index: number })[] {
    const out: (QuickPickItem & { index: number })[] = [];
    let separator: string | undefined;
    for (const [index, item] of items.entries()) {
        if (item.separator) {
            separator = item.label;
            continue;
        }
        out.push({ label: item.label, description: item.description, detail: item.detail, icon: item.icon, picked: item.picked, alwaysShow: item.alwaysShow, separator, index });
        separator = undefined;
    }
    return out;
}

async function quickPick(items: QuickPickItemDto[], options: QuickPickOptionsDto): Promise<number[] | null> {
    const pickItems = toPickItems(items);
    const base = { title: options.title, placeholder: options.placeHolder, items: pickItems, matchOnDescription: options.matchOnDescription };
    if (options.canPickMany) {
        const picked = await showQuickPickMany(base);
        return picked ? picked.map((p) => p.index) : null;
    }
    const picked = await showQuickPick(base);
    return picked ? [picked.index] : null;
}

function inputBox(options: InputBoxOptionsDto): Promise<string | undefined> {
    const rejected = options.validationMessage ? options.value : undefined;
    return showInputBox({
        title: options.title,
        prompt: options.prompt,
        placeholder: options.placeHolder,
        value: options.value,
        valueSelection: options.valueSelection,
        password: options.password,
        validate: (value) => (rejected !== undefined && value === rejected ? options.validationMessage : undefined),
    });
}

interface PickSession {
    items: QuickPickItemDto[];
    busy: boolean;
    wake?: () => void;
}

const pickSessions = new Map<string, PickSession>();

/** A `createQuickPick` picker. Items may arrive after it opened, so the item provider waits while the host is busy. */
function showPickSession(connection: HostConnection, handle: number, items: QuickPickItemDto[], busy: boolean, options: QuickPickOptionsDto) {
    const key = `${connection.id}:${handle}`;
    const session: PickSession = { items, busy };
    pickSessions.set(key, session);
    const event = (kind: string, payload?: unknown) => connection.rpc.notify('$quickPickEvent', handle, kind, payload);
    const provide = async (query: string) => {
        if (session.busy && session.items.length === 0) {
            const { promise, resolve } = Promise.withResolvers<void>();
            session.wake = resolve;
            await promise;
        }
        return filterItems(toPickItems(session.items), query, options.matchOnDescription);
    };
    const base = {
        title: options.title,
        placeholder: options.placeHolder,
        value: options.value,
        items: provide,
        onValueChange: (value: string) => event('value', value),
        onActive: (item: (QuickPickItem & { index: number }) | undefined) => event('active', item ? [item.index] : []),
    };
    const finished = options.canPickMany
        ? showQuickPickMany(base).then((picked) => picked && event('accept', picked.map((p) => p.index)))
        : showQuickPick({ ...base, onAccept: (item) => (event('accept', item ? [item.index] : []), false) });
    void finished.finally(() => {
        pickSessions.delete(key);
        event('hide');
    });
}

function installPickers(connection: HostConnection) {
    connection.rpc.handle('$showMessage', (severity: 'info' | 'warning' | 'error', message: string, options: MessageOptions, items: string[]) => showMessage(severity, message, options, items));
    connection.rpc.handle('$showQuickPick', quickPick);
    connection.rpc.handle('$showInputBox', async (options: InputBoxOptionsDto) => (await inputBox(options)) ?? null);
    connection.rpc.handle('$closeQuickInput', () => closeQuickInput());
    connection.rpc.handle('$quickPickShow', (handle: number, items: QuickPickItemDto[], busy: boolean, options: QuickPickOptionsDto) => showPickSession(connection, handle, items, busy, options));
    connection.rpc.handle('$quickPickItems', (handle: number, items: QuickPickItemDto[], busy: boolean) => {
        const session = pickSessions.get(`${connection.id}:${handle}`);
        if (!session) return;
        session.items = items;
        session.busy = busy;
        if (!busy || items.length) session.wake?.();
    });
}

interface StatusEntry {
    connection: HostConnection;
    dispose: () => void;
    set: (dto: StatusBarItemDto) => void;
}

const statusItems = new Map<string, StatusEntry>();

function updateStatus(connection: HostConnection, dto: StatusBarItemDto) {
    const existing = statusItems.get(dto.id);
    if (existing) return existing.set(dto);
    const [state, setState] = createSignal(dto);
    const dispose = registerStatusItem({
        id: `ext:${dto.id}`,
        alignment: dto.alignment,
        priority: dto.priority,
        text: () => (state().visible ? state().text : ''),
        tooltip: () => state().tooltip,
        kind: () => state().kind,
        command: () => void runCommandDto(connection, state().command),
    });
    statusItems.set(dto.id, { connection, dispose, set: setState });
}

const progress = new Map<string, { resolve: () => void; report: (message: string) => void }>();

function startProgress(connection: HostConnection, handle: number, options: { title?: string; extensionId: string }) {
    const { promise, resolve } = Promise.withResolvers<void>();
    void withProgress(options.title ?? extensionName(options.extensionId), async (report) => {
        progress.set(`${connection.id}:${handle}`, { resolve, report });
        await promise;
    });
}

function installStatus(connection: HostConnection) {
    connection.rpc.handle('$statusBarUpdate', (dto: StatusBarItemDto) => updateStatus(connection, dto));
    connection.rpc.handle('$statusBarDispose', (id: string) => {
        statusItems.get(id)?.dispose();
        statusItems.delete(id);
    });
    connection.rpc.handle('$setStatusBarMessage', (text: string | null, timeout: number) => setStatusMessage(text ?? undefined, timeout || 60 * 60 * 1000));
    connection.onDispose(() => {
        for (const [id, entry] of [...statusItems]) {
            if (entry.connection !== connection) continue;
            entry.dispose();
            statusItems.delete(id);
        }
        for (const [key, task] of [...progress]) {
            if (!key.startsWith(`${connection.id}:`)) continue;
            task.resolve();
            progress.delete(key);
        }
    });
    connection.rpc.handle('$progressStart', (handle: number, options: { title?: string; extensionId: string }) => startProgress(connection, handle, options));
    connection.rpc.handle('$progressReport', (handle: number, value: { message?: string }) => {
        if (value.message) progress.get(`${connection.id}:${handle}`)?.report(value.message);
    });
    connection.rpc.handle('$progressEnd', (handle: number) => {
        progress.get(`${connection.id}:${handle}`)?.resolve();
        progress.delete(`${connection.id}:${handle}`);
    });
}

async function fileDialog(kind: 'open' | 'save', options: FileDialogOptions): Promise<string[] | null> {
    if (isDesktop) return nativeFileDialog(kind, options);
    const path = await showInputBox({ title: options.title ?? (kind === 'save' ? 'Save As' : 'Open'), prompt: 'Enter an absolute path', value: options.defaultUri });
    return path ? [path] : null;
}

function installMisc(connection: HostConnection) {
    connection.rpc.handle('$outputAppend', (name: string, text: string) => appendRaw(name, text));
    connection.rpc.handle('$outputClear', (name: string) => clearOutput(name));
    connection.rpc.handle('$outputShow', (name: string) => showOutput(name));
    connection.rpc.handle('$showFileDialog', fileDialog);
    connection.rpc.handle('$clipboardRead', readClipboard);
    connection.rpc.handle('$clipboardWrite', (text: string) => copyToClipboard(text));
    connection.rpc.handle('$openExternal', async (target: string) => {
        await call('fs.openExternal', { target });
        return true;
    });
    connection.rpc.handle('$log', (level: string, text: string) => appendHostLog(`[${connection.name}] ${level === 'log' ? '' : `[${level}] `}${text}`));
    connection.rpc.handle('$reportIgnored', (extensionId: string, api: string) => {
        appendHostLog(`[${extensionId}] ${api} is not supported in Tiny VSC yet and was ignored`);
        setIgnored((map) => new Map(map).set(extensionId, [...(map.get(extensionId) ?? []), api]));
    });
}

export function installWindow(connection: HostConnection): void {
    installPickers(connection);
    installStatus(connection);
    installTerminals(connection);
    installMisc(connection);
}
