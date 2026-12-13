import * as jsonc from 'jsonc-parser';
import { createSignal } from 'solid-js';
import { bus } from './bus';
import { parseKeybindingsJson, setUserKeybindings } from './keybindings';
import { dirname, join } from './paths';
import { appInfo } from './platform';
import { call, RpcError } from './rpc';
import type { Disposer } from './emitter';
import { SETTINGS } from './settings-schema';

type SettingsObject = Record<string, unknown>;

const [user, setUser] = createSignal<SettingsObject>({});
const [workspace, setWorkspace] = createSignal<SettingsObject>({});
/** Language specific defaults from extensions' `configurationDefaults`, keyed by language id. */
const [languageDefaults, setLanguageDefaults] = createSignal<Record<string, SettingsObject>>({});
let userSettingsPath = '';
let userKeybindingsPath = '';
let workspaceRoot: string | undefined;

const STARTER = `// Tiny VSC user settings. Every VS Code setting name that Tiny VSC knows works here.
// Open the defaults with the command "Preferences: Open Default Settings (JSON)".
{
}
`;

function parseObject(text: string): SettingsObject {
    const value: unknown = jsonc.parse(text, [], { allowTrailingComma: true });
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as SettingsObject) : {};
}

function isObject(value: unknown): value is SettingsObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function lookup(source: SettingsObject, key: string): unknown {
    if (Object.hasOwn(source, key)) return source[key];
    let current: unknown = source;
    for (const part of key.split('.')) {
        if (!isObject(current) || !Object.hasOwn(current, part)) return undefined;
        current = current[part];
    }
    return current;
}

/**
 * Resolves a setting. Workspace beats user beats default, and `[language]` sections beat plain keys.
 * Object settings such as `files.exclude` merge across layers like in VS Code. Reactive.
 */
export function setting<T>(key: string, languageId?: string): T {
    const layers = [workspace(), user()];
    const candidates: unknown[] = [];
    if (languageId) {
        const section = `[${languageId}]`;
        for (const layer of layers) {
            const scoped = layer[section];
            if (isObject(scoped)) candidates.push(lookup(scoped, key));
        }
        const defaults = languageDefaults()[languageId];
        if (defaults) candidates.push(lookup(defaults, key));
    }
    for (const layer of layers) candidates.push(lookup(layer, key));
    const schema = SETTINGS[key];
    const fallback = schema?.default;
    if (schema?.type === 'object' && isObject(fallback)) {
        const merged: SettingsObject = { ...fallback };
        for (const candidate of candidates.toReversed()) {
            if (isObject(candidate)) Object.assign(merged, candidate);
            else if (schema.shorthand?.some((type) => typeof candidate === type)) {
                for (const field of Object.keys(fallback)) merged[field] = candidate;
            }
        }
        return merged as T;
    }
    const found = candidates.find((c) => c !== undefined);
    return (found === undefined ? fallback : found) as T;
}

/** Language defaults per language and key, newest registration last. Entries are objects so equal values stay apart. */
const defaultRegistrations = new Map<string, Map<string, { value: unknown }[]>>();

function publishLanguageDefaults(languageId: string) {
    const keys = defaultRegistrations.get(languageId) ?? new Map<string, { value: unknown }[]>();
    const values: SettingsObject = Object.fromEntries([...keys].map(([key, entries]) => [key, entries.at(-1)?.value]));
    setLanguageDefaults({ ...languageDefaults(), [languageId]: values });
}

/**
 * Adds default values for one language, like `"[markdown]": {"editor.wordWrap": "on"}` in an extension's
 * `configurationDefaults`. As in VS Code they beat plain user and workspace values but not `[language]` sections.
 * The newest live registration of a key wins, so disposing in any order leaves the right value.
 */
export function registerLanguageDefaults(languageId: string, values: SettingsObject): Disposer {
    const keys = defaultRegistrations.get(languageId) ?? new Map<string, { value: unknown }[]>();
    defaultRegistrations.set(languageId, keys);
    const own = Object.entries(values).map(([key, value]): [string, { value: unknown }] => {
        const entry = { value };
        keys.set(key, [...(keys.get(key) ?? []), entry]);
        return [key, entry];
    });
    publishLanguageDefaults(languageId);
    return () => {
        for (const [key, entry] of own) {
            const rest = (keys.get(key) ?? []).filter((e) => e !== entry);
            if (rest.length) keys.set(key, rest);
            else keys.delete(key);
        }
        publishLanguageDefaults(languageId);
    };
}

/** The `configurationDefaults` language sections of extensions, keyed by language id. Reactive. */
export function languageDefaultValues(): Record<string, SettingsObject> {
    return languageDefaults();
}

/** Every key with a user or workspace value. */
export function configuredKeys(): string[] {
    return [...new Set([...Object.keys(user()), ...Object.keys(workspace())])];
}

export function userSettingsFile(): string {
    return userSettingsPath;
}

export function userKeybindingsFile(): string {
    return userKeybindingsPath;
}

/** VS Code's user directory, a sibling of ours on every platform. */
export function vscodeUserDir(): string {
    return join(dirname(dirname(appInfo().configDir)), 'Code', 'User');
}

async function readFileOrNull(path: string): Promise<string | null> {
    try {
        const file = await call<{ content: string }>('fs.readFile', { path });
        return file.content;
    } catch (err) {
        if (err instanceof RpcError && err.code === 'notFound') return null;
        throw err;
    }
}

async function loadConfig(name: string, fallback: () => Promise<string>): Promise<{ path: string; content: string }> {
    const existing = await call<{ path: string; content: string | null }>('store.readConfig', { name });
    if (existing.content !== null) return { path: existing.path, content: existing.content };
    const content = await fallback();
    await call('store.writeConfig', { name, content });
    return { path: existing.path, content };
}

export async function loadUserConfig(): Promise<void> {
    const settingsFile = await loadConfig('settings.json', async () => (await readFileOrNull(join(vscodeUserDir(), 'settings.json'))) ?? STARTER);
    userSettingsPath = settingsFile.path;
    setUser(parseObject(settingsFile.content));
    const keybindingsFile = await loadConfig('keybindings.json', async () => (await readFileOrNull(join(vscodeUserDir(), 'keybindings.json'))) ?? '[\n]\n');
    userKeybindingsPath = keybindingsFile.path;
    setUserKeybindings(parseKeybindingsJson(keybindingsFile.content));
}

export async function loadWorkspaceSettings(root: string | undefined): Promise<void> {
    workspaceRoot = root;
    if (!root) {
        setWorkspace({});
        return;
    }
    const merged: SettingsObject = {};
    for (const rel of ['.vscode/settings.json', '.tiny-vsc/settings.json']) {
        const content = await readFileOrNull(join(root, ...rel.split('/')));
        if (content) Object.assign(merged, parseObject(content));
    }
    setWorkspace(merged);
}

/** Copies VS Code's settings or keybindings over ours. */
export async function importVsCodeConfig(name: 'settings.json' | 'keybindings.json'): Promise<boolean> {
    const content = await readFileOrNull(join(vscodeUserDir(), name));
    if (content === null) return false;
    await call('store.writeConfig', { name, content });
    await loadUserConfig();
    bus.configChanged.fire();
    return true;
}

/** Writes one setting into the user or workspace settings file, keeping comments. */
export async function updateSetting(key: string, value: unknown, target: 'user' | 'workspace' = 'user'): Promise<void> {
    const path = target === 'user' || !workspaceRoot ? userSettingsPath : join(workspaceRoot, '.vscode', 'settings.json');
    const text = (await readFileOrNull(path)) ?? '{}';
    const edits = jsonc.modify(text, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 4 } });
    await call('fs.writeFile', { path, content: jsonc.applyEdits(text, edits) });
    await (path === userSettingsPath ? loadUserConfig() : loadWorkspaceSettings(workspaceRoot));
    bus.configChanged.fire();
}

bus.fileSaved.on(({ path, content }) => {
    if (path === userSettingsPath) {
        setUser(parseObject(content));
    } else if (path === userKeybindingsPath) {
        setUserKeybindings(parseKeybindingsJson(content));
    } else if (workspaceRoot && /[\\/]\.(vscode|tiny-vsc)[\\/]settings\.json$/.test(path)) {
        void loadWorkspaceSettings(workspaceRoot);
    } else {
        return;
    }
    bus.configChanged.fire();
});
