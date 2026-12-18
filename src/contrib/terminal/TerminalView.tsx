import { createEffect, createSignal, For, onCleanup, onMount, Show, untrack } from 'solid-js';
import { executeCommand } from '../../lib/commands';
import { keybindingFor } from '../../lib/keybindings';
import { showContextMenu } from '../../workbench/contextmenu';
import { acceptPaths, droppedPaths, FILES_MIME, nativeDropTarget, TAB_PATH_MIME } from '../../workbench/externalFiles';
import { isViewVisible } from '../../workbench/layout';
import { notify } from '../../workbench/notifications';
import { Sash } from '../../workbench/Sash';
import { Codicon } from '../../workbench/ui';
import { FindWidget } from './FindWidget';
import type { TerminalInstance } from './instance';
import { droppedPathText } from './shellpaths';
import { activeGroup, activeTerminal, allTerminals, createTerminal, groups, killTerminal, revealTerminal, shellOf, type TerminalGroup } from './state';

const MIN_PANE_WIDTH = 80;

function terminalMenu(event: MouseEvent, instance: TerminalInstance) {
    const run = (command: string) => () => {
        revealTerminal(instance);
        void executeCommand(command);
    };
    showContextMenu(event, [
        { label: 'Copy', keybinding: keybindingFor('workbench.action.terminal.copySelection'), disabled: !instance.term.hasSelection(), run: run('workbench.action.terminal.copySelection') },
        { label: 'Paste', keybinding: keybindingFor('workbench.action.terminal.paste'), run: run('workbench.action.terminal.paste') },
        { label: 'Select All', keybinding: keybindingFor('workbench.action.terminal.selectAll'), run: run('workbench.action.terminal.selectAll') },
        { separator: true },
        { label: 'Clear Terminal', keybinding: keybindingFor('workbench.action.terminal.clear'), run: run('workbench.action.terminal.clear') },
        { label: 'Split Terminal', keybinding: keybindingFor('workbench.action.terminal.split'), run: run('workbench.action.terminal.split') },
        { separator: true },
        { label: 'Rename...', run: run('workbench.action.terminal.rename') },
        { label: 'Kill Terminal', run: () => killTerminal(instance) },
    ]);
}

function TerminalPane(props: { instance: TerminalInstance; first: boolean }) {
    let slot!: HTMLDivElement;
    const [dropping, setDropping] = createSignal(false);
    const paste = (paths: string[]) => {
        const instance = props.instance;
        // A terminal whose process exited closes on input, including a late native drop.
        if (instance.exited()) return;
        const text = droppedPathText(paths, shellOf(instance));
        if (!text) {
            notify.warn('Tiny VSC cannot paste these files as absolute paths in the terminal.');
            return;
        }
        instance.term.paste(text);
        revealTerminal(instance);
    };
    const target = nativeDropTarget(paste);
    const takes = (event: DragEvent) => {
        if (props.instance.exited()) return false;
        if (acceptPaths(event)) return true;
        if (!event.dataTransfer?.types.includes(TAB_PATH_MIME)) return false;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        return true;
    };
    onMount(() => {
        slot.append(props.instance.host);
        props.instance.attach();
        const observer = new ResizeObserver(() => props.instance.scheduleFit());
        observer.observe(slot);
        onCleanup(() => observer.disconnect());
    });
    return (
        <div
            class="terminal-pane"
            classList={{ first: props.first, active: activeTerminal() === props.instance, dropping: dropping() }}
            style={{ flex: `${props.instance.weight()} 1 0` }}
            data-terminal-key={props.instance.key}
            data-file-drop-target={props.instance.exited() ? undefined : target}
            onContextMenu={(e) => terminalMenu(e, props.instance)}
            onDragOver={(e) => takes(e) && setDropping(true)}
            onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setDropping(false)}
            onDrop={(e) => {
                setDropping(false);
                if (!takes(e)) return;
                const tab = e.dataTransfer?.getData(TAB_PATH_MIME);
                const entries = e.dataTransfer?.getData(FILES_MIME);
                paste(tab ? [tab] : entries ? JSON.parse(entries) : droppedPaths(e));
            }}
        >
            <div class="terminal-slot" ref={slot} />
            <Show when={props.instance.findOpen()}>
                <FindWidget instance={props.instance} />
            </Show>
        </div>
    );
}

/** Terminals of one group side by side, with sashes between them. */
function GroupView(props: { group: TerminalGroup }) {
    let container!: HTMLDivElement;
    let start: number[] = [];
    const resize = (index: number, delta: number) => {
        const terminals = props.group.terminals;
        const total = start.reduce((a, b) => a + b, 0);
        const perPixel = total / Math.max(1, container.clientWidth);
        const min = MIN_PANE_WIDTH * perPixel;
        const pair = start[index] + start[index + 1];
        const left = Math.min(pair - min, Math.max(min, start[index] + delta * perPixel));
        terminals[index].setWeight(left);
        terminals[index + 1].setWeight(pair - left);
    };
    return (
        <div class="terminal-group" ref={container}>
            <For each={props.group.terminals}>
                {(instance, index) => (
                    <>
                        <Show when={index() > 0}>
                            <Sash
                                orientation="vertical"
                                onStart={() => (start = props.group.terminals.map((t) => t.weight()))}
                                onDrag={(delta) => resize(index() - 1, delta)}
                                onReset={() => props.group.terminals.forEach((t) => t.setWeight(1))}
                            />
                        </Show>
                        <TerminalPane instance={instance} first={index() === 0} />
                    </>
                )}
            </For>
        </div>
    );
}

function TabRow(props: { instance: TerminalInstance; split: boolean }) {
    return (
        <div
            class="list-row terminal-tab"
            classList={{ selected: activeTerminal() === props.instance, split: props.split }}
            role="listitem"
            title={props.instance.name()}
            onClick={() => revealTerminal(props.instance)}
            onDblClick={() => void executeCommand('workbench.action.terminal.rename')}
            onContextMenu={(e) => terminalMenu(e, props.instance)}
        >
            <Codicon name="terminal" />
            <span class="terminal-tab-label">{props.instance.name()}</span>
            <Show when={props.instance.exited()}>
                <Codicon name="debug-stop" class="terminal-tab-exited" title="Process exited" />
            </Show>
            <span class="terminal-tab-actions">
                <button
                    type="button"
                    class="action-button"
                    title="Split Terminal"
                    onClick={(e) => {
                        e.stopPropagation();
                        revealTerminal(props.instance);
                        void executeCommand('workbench.action.terminal.split');
                    }}
                >
                    <Codicon name="split-horizontal" />
                </button>
                <button
                    type="button"
                    class="action-button"
                    title="Kill Terminal"
                    onClick={(e) => {
                        e.stopPropagation();
                        killTerminal(props.instance);
                    }}
                >
                    <Codicon name="trash" />
                </button>
            </span>
        </div>
    );
}

/** List of terminals on the right, shown once there is more than one. */
function TabList() {
    return (
        <div class="terminal-tabs" role="list">
            <For each={groups()}>
                {(group) => (
                    <div class="terminal-tab-group" classList={{ split: group.terminals.length > 1 }}>
                        <For each={group.terminals}>{(instance) => <TabRow instance={instance} split={group.terminals.length > 1} />}</For>
                    </div>
                )}
            </For>
        </div>
    );
}

export function TerminalView() {
    createEffect(() => {
        if (isViewVisible('terminal') && groups().length === 0) untrack(() => createTerminal());
    });
    return (
        <div class="terminal-view">
            <div class="terminal-main">
                <Show when={activeGroup()} keyed>
                    {(group) => <GroupView group={group} />}
                </Show>
            </div>
            <Show when={allTerminals().length > 1}>
                <TabList />
            </Show>
        </div>
    );
}
