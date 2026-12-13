import { untrack } from 'solid-js';
import { activeCodeEditor } from '../../editor/editors';
import { readClipboard } from '../../lib/clipboard';
import { type Command, registerCommands } from '../../lib/commands';
import { getContext } from '../../lib/context';
import { DEFAULT_KEYBINDINGS, type KeybindingRule } from '../../lib/keybindings-defaults';
import { parseChord, registerDefaultKeybindings } from '../../lib/keybindings';
import { setLayout } from '../../workbench/layout';
import { showInputBox } from '../../workbench/quickinput';
import type { TerminalInstance } from './instance';
import { activeTerminal, allTerminals, createTerminal, type CreateOptions, focusRelative, killTerminal, revealTerminal } from './state';
import { pickAndRunTask, reRunTask, runGroupTask } from './tasks';

const CATEGORY = 'Terminal';

function ensureTerminal(): TerminalInstance {
    return activeTerminal() ?? allTerminals()[0] ?? createTerminal();
}

function withActive(run: (terminal: TerminalInstance) => unknown): () => unknown {
    return () => {
        const terminal = untrack(activeTerminal);
        return terminal ? run(terminal) : undefined;
    };
}

function toggleTerminal() {
    if (getContext('terminalFocus')) {
        setLayout({ panelVisible: false });
        return;
    }
    revealTerminal(ensureTerminal());
}

function focusFind(terminal: TerminalInstance) {
    revealTerminal(terminal, false);
    if (!terminal.findOpen()) {
        terminal.setFindOpen(true);
        return;
    }
    const field = document.querySelector<HTMLInputElement>(`[data-terminal-key="${terminal.key}"] .terminal-find-field`);
    field?.focus();
    field?.select();
}

async function paste(terminal: TerminalInstance) {
    const text = await readClipboard();
    if (text) terminal.term.paste(text);
    terminal.focus();
}

function runSelectedText() {
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    if (!editor || !model || !selection) return;
    const text = selection.isEmpty() ? model.getLineContent(selection.startLineNumber) : model.getValueInRange(selection);
    const terminal = ensureTerminal();
    revealTerminal(terminal, false);
    terminal.send(`${text.replaceAll(/\r?\n/g, '\r')}\r`);
}

async function rename(terminal: TerminalInstance) {
    const name = await showInputBox({ prompt: 'Enter terminal name', value: terminal.name(), valueSelection: [0, terminal.name().length] });
    if (name?.trim()) terminal.setName(name.trim());
    terminal.focus();
}

function killActive() {
    killTerminal(untrack(activeTerminal));
    untrack(activeTerminal)?.focus();
}

function terminalCommands(): Command[] {
    const id = (name: string) => `workbench.action.terminal.${name}`;
    return [
        { id: id('new'), title: 'Create New Terminal', category: CATEGORY, icon: 'add', run: (options?: CreateOptions) => revealTerminal(createTerminal({ cwd: options?.cwd, name: options?.name, command: options?.command })) },
        { id: id('toggleTerminal'), title: 'Toggle Terminal', category: 'View', run: toggleTerminal },
        { id: id('focus'), title: 'Focus Terminal', category: CATEGORY, run: () => revealTerminal(ensureTerminal()) },
        {
            id: id('split'),
            title: 'Split Terminal',
            category: CATEGORY,
            icon: 'split-horizontal',
            run: () => {
                const base = untrack(activeTerminal);
                revealTerminal(createTerminal(base ? { splitFrom: base } : {}));
            },
        },
        { id: id('kill'), title: 'Kill the Active Terminal Instance', category: CATEGORY, icon: 'trash', run: killActive },
        { id: id('clear'), title: 'Clear', category: CATEGORY, run: withActive((t) => t.term.clear()) },
        { id: id('focusFind'), title: 'Focus Find', category: CATEGORY, run: withActive(focusFind) },
        { id: id('copySelection'), title: 'Copy Selection', category: CATEGORY, run: withActive((t) => t.copySelection()) },
        { id: id('paste'), title: 'Paste into Active Terminal', category: CATEGORY, run: withActive(paste) },
        { id: id('selectAll'), title: 'Select All', category: CATEGORY, run: withActive((t) => t.term.selectAll()) },
        { id: id('sendSequence'), title: 'Send Custom Sequence to Terminal', category: CATEGORY, palette: false, run: (args?: { text?: string }) => args?.text && untrack(activeTerminal)?.send(args.text) },
        { id: id('runSelectedText'), title: 'Run Selected Text In Active Terminal', category: CATEGORY, run: runSelectedText },
        { id: id('focusNext'), title: 'Focus Next Terminal', category: CATEGORY, run: () => focusRelative(1) },
        { id: id('focusPrevious'), title: 'Focus Previous Terminal', category: CATEGORY, run: () => focusRelative(-1) },
        { id: id('rename'), title: 'Rename', category: CATEGORY, run: withActive(rename) },
        { id: 'workbench.action.tasks.runTask', title: 'Run Task', category: 'Tasks', run: pickAndRunTask },
        { id: 'workbench.action.tasks.reRunTask', title: 'Rerun Last Task', category: 'Tasks', run: reRunTask },
        { id: 'workbench.action.tasks.build', title: 'Run Build Task', category: 'Tasks', run: () => runGroupTask('build') },
        { id: 'workbench.action.tasks.test', title: 'Run Test Task', category: 'Tasks', run: () => runGroupTask('test') },
    ];
}

/** Commands that keep their keybinding while a terminal has focus, like VS Code's commandsToSkipShell. */
const SKIP_SHELL =
    /^workbench\.action\.(showCommands|quickOpen|togglePanel|toggleSidebarVisibility|terminal\.|tasks\.|focus\w+EditorGroup|nextEditor|previousEditor|zoom|findInFiles|replaceInFiles|openSettings|newWindow|closeWindow|toggleZenMode|navigateBack|navigateForward|output\.)|^workbench\.(view|actions\.view)\./;
const AREA_WHEN = /editorTextFocus|editorFocus|inputFocus|explorerFocus|scmInputFocus|terminalFocus/;

/** Default keybindings without a focus condition would swallow keys like Ctrl+R or Ctrl+E that the shell needs. */
function shellFirstRules(): KeybindingRule[] {
    return DEFAULT_KEYBINDINGS.filter((rule) => {
        if (SKIP_SHELL.test(rule.command) || (rule.when && AREA_WHEN.test(rule.when))) return false;
        const first = parseChord(rule.key.split(' ')[0]);
        return first !== undefined && !first.includes('meta+');
    }).flatMap((rule) => [
        { key: rule.key, command: `-${rule.command}` },
        { ...rule, when: rule.when ? `(${rule.when}) && !terminalFocus` : '!terminalFocus' },
    ]);
}

function terminalKeybindings(): KeybindingRule[] {
    const send = (key: string, text: string, when = 'terminalFocus && isMac'): KeybindingRule => ({ key, command: 'workbench.action.terminal.sendSequence', args: { text }, when });
    return [
        { key: 'mod+shift+b', command: 'workbench.action.tasks.build' },
        { key: 'mod+\\', command: 'workbench.action.terminal.split', when: 'terminalFocus && isMac' },
        { key: 'ctrl+shift+5', command: 'workbench.action.terminal.split', when: 'terminalFocus' },
        { key: 'mod+shift+]', command: 'workbench.action.terminal.focusNext', when: 'terminalFocus' },
        { key: 'mod+shift+[', command: 'workbench.action.terminal.focusPrevious', when: 'terminalFocus' },
        { key: 'mod+alt+right', command: 'workbench.action.terminal.focusNext', when: 'terminalFocus' },
        { key: 'mod+alt+left', command: 'workbench.action.terminal.focusPrevious', when: 'terminalFocus' },
        { key: 'mod+a', command: 'workbench.action.terminal.selectAll', when: 'terminalFocus && isMac' },
        { key: 'ctrl+shift+c', command: 'workbench.action.terminal.copySelection', when: 'terminalFocus && terminalTextSelected && !isMac' },
        { key: 'ctrl+shift+v', command: 'workbench.action.terminal.paste', when: 'terminalFocus && !isMac' },
        send('mod+backspace', '\u0015'),
        send('mod+left', '\u0001'),
        send('mod+right', '\u0005'),
        send('alt+left', '\u001bb'),
        send('alt+right', '\u001bf'),
        ...shellFirstRules(),
    ];
}

export function registerTerminalCommands(): void {
    registerCommands(terminalCommands());
    registerDefaultKeybindings(terminalKeybindings());
}
