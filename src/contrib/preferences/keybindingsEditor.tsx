import * as jsonc from 'jsonc-parser';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { openEditor, openFile, pageInput } from '@/editor/editors';
import { type PageProps, registerPage } from '@/editor/pages';
import { bus } from '@/lib/bus';
import { copyToClipboard } from '@/lib/clipboard';
import { commandLabel, getCommand, paletteCommands, registerCommands } from '@/lib/commands';
import { chordFromEvent, chordLabel, type KeybindingRule, parseChord, resolvedKeybindings } from '@/lib/keybindings';
import { isMac } from '@/lib/platform';
import { call, RpcError } from '@/lib/rpc';
import { userKeybindingsFile } from '@/lib/settings';
import { showContextMenu } from '@/workbench/contextmenu';
import { notify } from '@/workbench/notifications';
import { showInputBox } from '@/workbench/quickinput';
import { Codicon, KeybindingLabel, VirtualList } from '@/workbench/ui';

interface Row {
    id: string;
    command: string;
    title: string;
    chords: string[];
    keys: string;
    when: string;
    args?: unknown;
    source: 'Default' | 'User' | '';
    search: string;
}

let captureHandler: ((event: KeyboardEvent) => void) | undefined;

// Registered when this module loads, before the global keybinding dispatcher, so recording sees every key first and can keep it from running commands.
window.addEventListener(
    'keydown',
    (event) => {
        if (!captureHandler) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        captureHandler(event);
    },
    true,
);

const FORMAT: jsonc.FormattingOptions = { insertSpaces: true, tabSize: 4, eol: '\n' };

/** Writes a canonical chord sequence like `ctrl+shift+meta+k` in keybindings.json form. */
function keyText(chords: string[]): string {
    return chords.map((chord) => chord.replace(/\bmeta\+/, isMac ? 'cmd+' : 'meta+')).join(' ');
}

function sameKey(rule: KeybindingRule, chords: string[]): boolean {
    return (rule.key ?? '').trim().split(/\s+/).map(parseChord).join(' ') === chords.join(' ');
}

function buildRows(): Row[] {
    const rows: Row[] = [];
    const bound = new Set<string>();
    for (const rule of resolvedKeybindings()) {
        bound.add(rule.command);
        const command = getCommand(rule.command);
        const title = command ? commandLabel(command) : rule.command;
        const keys = rule.chords.map(chordLabel).join(' ');
        const source = rule.source === 'user' ? 'User' : 'Default';
        rows.push({ id: `${rule.command}|${rule.chords.join(' ')}|${rule.when ?? ''}`, command: rule.command, title, chords: rule.chords, keys, when: rule.when ?? '', args: rule.args, source, search: `${title} ${rule.command} ${keys} ${rule.chords.join(' ')} ${rule.when ?? ''} ${source}`.toLowerCase() });
    }
    for (const command of paletteCommands()) {
        if (bound.has(command.id)) continue;
        const title = commandLabel(command);
        rows.push({ id: `cmd:${command.id}`, command: command.id, title, chords: [], keys: '', when: '', source: '', search: `${title} ${command.id}`.toLowerCase() });
    }
    return rows.toSorted((a, b) => a.title.localeCompare(b.title));
}

async function readKeybindingsText(): Promise<string> {
    try {
        return (await call<{ content: string }>('fs.readFile', { path: userKeybindingsFile() })).content;
    } catch (err) {
        if (err instanceof RpcError && err.code === 'notFound') return '[\n]\n';
        throw err;
    }
}

/** Applies edits to the user keybindings.json and reloads the keybindings from it. */
async function editKeybindings(build: (text: string, rules: KeybindingRule[]) => jsonc.Edit[][]) {
    const path = userKeybindingsFile();
    let text = await readKeybindingsText();
    const parsed: unknown = jsonc.parse(text, [], { allowTrailingComma: true });
    const rules = Array.isArray(parsed) ? (parsed as KeybindingRule[]) : [];
    for (const step of build(text, rules)) text = jsonc.applyEdits(text, step);
    await call('fs.writeFile', { path, content: text });
    bus.fileSaved.fire({ path, content: text });
}

function append(text: string, rule: KeybindingRule): jsonc.Edit[] {
    return jsonc.modify(text, [-1], rule, { formattingOptions: FORMAT, isArrayInsertion: true });
}

function userIndex(rules: KeybindingRule[], row: Row): number {
    return rules.findIndex((rule) => rule.command === row.command && sameKey(rule, row.chords) && (rule.when ?? '') === row.when);
}

/** Edits a binding. User entries change in place, default ones get a new entry plus a `-command` entry that removes the default. */
function changeBinding(row: Row, next: { chords?: string[]; when?: string; remove?: boolean }) {
    return editKeybindings((text, rules) => {
        const steps: jsonc.Edit[][] = [];
        let current = text;
        const push = (edits: jsonc.Edit[]) => {
            steps.push(edits);
            current = jsonc.applyEdits(current, edits);
        };
        const index = row.source === 'User' ? userIndex(rules, row) : -1;
        const when = next.when ?? row.when;
        const replacement: KeybindingRule = { key: keyText(next.chords ?? row.chords), command: row.command, ...(when ? { when } : {}), ...(row.args === undefined ? {} : { args: row.args }) };
        if (index !== -1) {
            push(jsonc.modify(current, [index], next.remove ? undefined : replacement, { formattingOptions: FORMAT }));
            return steps;
        }
        if (!next.remove) push(append(current, replacement));
        if (row.chords.length > 0) push(append(current, { key: keyText(row.chords), command: `-${row.command}`, ...(row.when ? { when: row.when } : {}) }));
        return steps;
    });
}

function resetBinding(row: Row) {
    return editKeybindings((text, rules) => {
        const doomed = rules.flatMap((rule, index) => (rule.command === row.command || rule.command === `-${row.command}` ? [index] : []));
        let current = text;
        return doomed.toReversed().map((index) => {
            const edits = jsonc.modify(current, [index], undefined, { formattingOptions: FORMAT });
            current = jsonc.applyEdits(current, edits);
            return edits;
        });
    });
}

const [recording, setRecording] = createSignal<{ row: Row; chords: string[] } | undefined>();

function startRecording(row: Row) {
    setRecording({ row, chords: [] });
    captureHandler = (event) => {
        const state = recording();
        if (!state) return;
        const chord = chordFromEvent(event);
        if (!chord) return;
        if (chord === 'escape') return stopRecording();
        if (chord === 'enter' && state.chords.length > 0) {
            stopRecording();
            void changeBinding(state.row, { chords: state.chords }).catch((err: unknown) => notify.error(err));
            return;
        }
        setRecording({ row: state.row, chords: state.chords.length >= 2 ? [chord] : [...state.chords, chord] });
    };
}

function stopRecording() {
    captureHandler = undefined;
    setRecording(undefined);
}

function RecordWidget() {
    return (
        <Show when={recording()}>
            {(state) => (
                <Portal>
                    <div class="kb-record-backdrop" onClick={stopRecording}>
                        <div class="kb-record" onClick={(e) => e.stopPropagation()}>
                            <div class="kb-record-message">Press desired key combination and then press ENTER.</div>
                            <div class="kb-record-keys">
                                <Show when={state().chords.length > 0} fallback={<span class="kb-record-placeholder">{state().row.title}</span>}>
                                    <KeybindingLabel keys={state().chords.map(chordLabel).join(' ')} />
                                </Show>
                            </div>
                        </div>
                    </div>
                </Portal>
            )}
        </Show>
    );
}

async function editWhen(row: Row) {
    const when = await showInputBox({ prompt: `When expression for ${row.title}`, value: row.when, placeholder: 'editorTextFocus && !inputFocus' });
    if (when === undefined || row.chords.length === 0) return;
    await changeBinding(row, { when });
}

function rowMenu(event: MouseEvent, row: Row) {
    showContextMenu(event, [
        { label: 'Copy', run: () => copyToClipboard(`${row.title} ${row.keys}`.trim()) },
        { label: 'Copy Command ID', run: () => copyToClipboard(row.command) },
        { separator: true },
        { label: row.chords.length > 0 ? 'Change Keybinding...' : 'Add Keybinding...', run: () => startRecording(row) },
        { label: 'Change When Expression...', disabled: row.chords.length === 0, run: () => editWhen(row) },
        { label: 'Remove Keybinding', disabled: row.chords.length === 0, run: () => changeBinding(row, { remove: true }) },
        { label: 'Reset Keybinding', disabled: row.source !== 'User', run: () => resetBinding(row) },
    ]);
}

function KeybindingRow(props: { row: Row; selected: boolean; onSelect: () => void }) {
    return (
        <div class="kb-row" classList={{ selected: props.selected, user: props.row.source === 'User' }} onClick={() => props.onSelect()} onDblClick={() => startRecording(props.row)} onContextMenu={(e) => rowMenu(e, props.row)}>
            <span class="kb-col kb-command" title={props.row.command}>
                <button type="button" class="action-button kb-edit" title="Change Keybinding" onClick={(e) => {
                    e.stopPropagation();
                    startRecording(props.row);
                }}>
                    <Codicon name={props.row.chords.length > 0 ? 'edit' : 'add'} />
                </button>
                <span class="kb-title">{props.row.title}</span>
                <span class="kb-id">{props.row.command}</span>
            </span>
            <span class="kb-col kb-keys">
                <KeybindingLabel keys={props.row.keys || undefined} />
            </span>
            <span class="kb-col kb-when" title={props.row.when}>{props.row.when || '-'}</span>
            <span class="kb-col kb-source">{props.row.source || '-'}</span>
        </div>
    );
}

function SearchBox(props: { query: string; setQuery: (query: string) => void }) {
    const [recordKeys, setRecordKeys] = createSignal(false);
    let chords: string[] = [];
    const capture = (event: KeyboardEvent) => {
        const chord = chordFromEvent(event);
        if (!chord) return;
        if (chord === 'escape') {
            setRecordKeys(false);
            focusOut();
            return;
        }
        chords = chords.length >= 2 ? [chord] : [...chords, chord];
        props.setQuery(`"${chords.map(chordLabel).join(' ')}"`);
    };
    const focusIn = () => {
        if (!recordKeys()) return;
        chords = [];
        captureHandler = capture;
    };
    const focusOut = () => {
        if (captureHandler === capture) captureHandler = undefined;
    };
    onCleanup(focusOut);
    let input!: HTMLInputElement;
    return (
        <div class="kb-search">
            <input ref={input} class="input" type="search" placeholder={recordKeys() ? 'Recording keys. Press Escape to exit' : 'Type to search in keybindings'} value={props.query} onInput={(e) => props.setQuery(e.currentTarget.value)} onFocus={focusIn} onBlur={focusOut} autofocus />
            <button type="button" class="action-button" classList={{ checked: recordKeys() }} title="Record Keys" onClick={() => {
                setRecordKeys(!recordKeys());
                focusOut();
                input.focus();
                focusIn();
            }}>
                <Codicon name="record-keys" />
            </button>
            <button type="button" class="action-button" title="Open Keyboard Shortcuts (JSON)" onClick={() => void openFile(userKeybindingsFile())}>
                <Codicon name="json" />
            </button>
        </div>
    );
}

function matches(row: Row, query: string): boolean {
    const exact = /^"(.+)"$/.exec(query.trim());
    if (exact) return row.keys === exact[1] || row.keys.startsWith(`${exact[1]} `);
    return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => row.search.includes(word));
}

function KeybindingsPage(props: PageProps) {
    const [query, setQuery] = createSignal(typeof props.props.query === 'string' ? props.props.query : '');
    const [selected, setSelected] = createSignal<string>();
    const rows = createMemo(buildRows);
    const filtered = createMemo(() => rows().filter((row) => matches(row, query())));
    return (
        <div class="kb-page">
            <SearchBox query={query()} setQuery={setQuery} />
            <div class="kb-header-row">
                <span class="kb-col kb-command">Command</span>
                <span class="kb-col kb-keys">Keybinding</span>
                <span class="kb-col kb-when">When</span>
                <span class="kb-col kb-source">Source</span>
            </div>
            <VirtualList items={filtered()} rowHeight={24} class="kb-list" tabIndex={0} role="listbox">
                {(row) => <KeybindingRow row={row} selected={selected() === row.id} onSelect={() => setSelected(row.id)} />}
            </VirtualList>
            <RecordWidget />
        </div>
    );
}

/** Keyboard Shortcuts editor that records keys and writes the user keybindings.json. */
export function registerKeybindingsEditor(): void {
    registerPage('keybindings', KeybindingsPage);
    registerCommands([
        {
            id: 'workbench.action.openGlobalKeybindings',
            title: 'Open Keyboard Shortcuts',
            category: 'Preferences',
            icon: 'record-keys',
            run: (query?: string) => openEditor(pageInput('keybindings', 'Keyboard Shortcuts', { query: typeof query === 'string' ? query : '' }, 'record-keys')),
        },
        { id: 'workbench.action.openGlobalKeybindingsFile', title: 'Open Keyboard Shortcuts (JSON)', category: 'Preferences', run: () => openFile(userKeybindingsFile()) },
    ]);
}
