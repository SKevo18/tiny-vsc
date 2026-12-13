import { createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { copyToClipboard } from '@/lib/clipboard';
import { showContextMenu } from '@/workbench/contextmenu';
import { notify } from '@/workbench/notifications';
import { showInputBox } from '@/workbench/quickinput';
import { Codicon } from '@/workbench/ui';
import { addDataBreakpoint } from './breakpoints';
import { addWatch } from './launch';
import { debugVersion, fetchVariables, focus, invalidateDebugViews } from './manager';
import type { DataBreakpointInfoResponse, Variable } from './protocol';
import type { DebugSession } from './session';

const [expanded, setExpanded] = createSignal<ReadonlyMap<string, boolean>>(new Map());

function isExpanded(path: string, fallback: boolean): boolean {
    return expanded().get(path) ?? fallback;
}

function toggle(path: string, fallback: boolean) {
    const next = new Map(expanded());
    next.set(path, !isExpanded(path, fallback));
    setExpanded(next);
}

export function collapseAllVariables(): void {
    setExpanded(new Map([...expanded().keys()].map((key) => [key, false])));
}

/** CSS class for the value color, from the type or the look of the value. */
export function valueKind(value: string, type?: string): string {
    const t = type?.toLowerCase() ?? '';
    if (/^(['"`]|b'|b")/.test(value) || t === 'str' || t === 'string') return 'string';
    if (/^(true|false|True|False)$/.test(value) || t === 'bool' || t === 'boolean') return 'boolean';
    if (/^(None|nil|null|undefined|NULL)$/.test(value)) return 'null';
    if (/^-?(\d|\.\d)/.test(value)) return 'number';
    return 'value';
}

export interface VariableLike {
    name: string;
    value: string;
    type?: string;
    variablesReference: number;
    evaluateName?: string;
    error?: boolean;
}

async function setValue(session: DebugSession, parentRef: number, variable: VariableLike) {
    const caps = session.capabilities();
    const value = await showInputBox({ title: `Set Value of ${variable.name}`, value: variable.value, valueSelection: [0, variable.value.length] });
    if (value === undefined) return;
    try {
        if (caps.supportsSetVariable) await session.request('setVariable', { variablesReference: parentRef, name: variable.name, value });
        else if (caps.supportsSetExpression && variable.evaluateName) await session.request('setExpression', { expression: variable.evaluateName, value });
        invalidateDebugViews();
    } catch (err) {
        notify.error(err);
    }
}

/** Asks the adapter whether the variable can take a data breakpoint, and adds one that breaks when its value changes. */
async function breakOnValueChange(session: DebugSession, parentRef: number, variable: VariableLike) {
    try {
        const frameId = focus()?.session === session ? focus()?.frameId : undefined;
        const info = await session.request<DataBreakpointInfoResponse>('dataBreakpointInfo', { variablesReference: parentRef, name: variable.name, frameId });
        if (info.dataId === null) {
            notify.info(info.description || `${variable.name} cannot take a data breakpoint.`);
            return;
        }
        const accessType = !info.accessTypes || info.accessTypes.includes('write') ? 'write' : info.accessTypes[0];
        addDataBreakpoint({ dataId: info.dataId, label: info.description || variable.name, accessType, sessionId: session.id });
    } catch (err) {
        notify.error(err);
    }
}

function variableMenu(event: MouseEvent, session: DebugSession, parentRef: number | undefined, variable: VariableLike) {
    const caps = session.capabilities();
    const canSet = parentRef !== undefined && (caps.supportsSetVariable || (caps.supportsSetExpression && Boolean(variable.evaluateName)));
    const dataBreakpoint = caps.supportsDataBreakpoints && parentRef !== undefined ? [{ separator: true }, { label: 'Break on Value Change', run: () => breakOnValueChange(session, parentRef, variable) }] : [];
    showContextMenu(event, [
        { label: 'Set Value', disabled: !canSet, run: () => parentRef !== undefined && setValue(session, parentRef, variable) },
        { label: 'Copy Value', run: () => copyToClipboard(variable.value) },
        { label: 'Copy as Expression', disabled: !variable.evaluateName, run: () => copyToClipboard(variable.evaluateName ?? '') },
        { separator: true },
        { label: 'Add to Watch', disabled: !variable.evaluateName, run: () => addWatch(variable.evaluateName ?? variable.name) },
        ...dataBreakpoint,
    ]);
}

/**
 * One variable row and, when expanded, its children fetched lazily from the adapter. Snapshot nodes, such as REPL
 * results, fetch once and keep their children after the program moves on, because their references expire.
 */
export function VariableNode(props: { session: DebugSession; variable: VariableLike; path: string; depth: number; parentRef?: number; defaultExpanded?: boolean; nameless?: boolean; snapshot?: boolean; actions?: JSX.Element; onDblClick?: () => void }) {
    const expandable = () => props.variable.variablesReference > 0;
    const open = () => expandable() && isExpanded(props.path, props.defaultExpanded ?? false);
    const [children] = createResource(
        () => {
            if (!open()) return undefined;
            if (props.snapshot) return { ref: props.variable.variablesReference, version: 0 };
            return props.session.state() === 'stopped' ? { ref: props.variable.variablesReference, version: debugVersion() } : undefined;
        },
        ({ ref }) => fetchVariables(props.session, ref).catch((err: unknown): Variable[] => [{ name: 'error', value: err instanceof Error ? err.message : String(err), variablesReference: 0 }]),
    );
    const canSet = () => props.parentRef !== undefined && (props.session.capabilities().supportsSetVariable ?? false);
    return (
        <>
            <div
                class="tree-row debug-variable"
                style={{ 'padding-left': `${props.depth * 8 + 4}px` }}
                title={props.variable.type ? `${props.variable.name}: ${props.variable.type}` : props.variable.value}
                onClick={() => expandable() && toggle(props.path, props.defaultExpanded ?? false)}
                onDblClick={() => {
                    if (props.onDblClick) props.onDblClick();
                    else if (canSet() && props.parentRef !== undefined) void setValue(props.session, props.parentRef, props.variable);
                }}
                onContextMenu={(e) => variableMenu(e, props.session, props.parentRef, props.variable)}
            >
                <span class="twistie">
                    <Show when={expandable()}>
                        <Codicon name={open() ? 'chevron-down' : 'chevron-right'} />
                    </Show>
                </span>
                <Show when={!props.nameless}>
                    <span class="debug-var-name">{props.variable.name}</span>
                    <Show when={props.variable.value !== ''}>
                        <span class="debug-var-separator">:</span>
                    </Show>
                </Show>
                <span class={`debug-var-value ${props.variable.error ? 'error' : valueKind(props.variable.value, props.variable.type)}`}>{props.variable.value}</span>
                <Show when={props.actions}>
                    <span class="debug-row-actions">{props.actions}</span>
                </Show>
            </div>
            <Show when={open()}>
                <For each={children() ?? []}>{(child) => <VariableNode session={props.session} variable={child} path={`${props.path}/${child.name}`} depth={props.depth + 1} parentRef={props.variable.variablesReference} snapshot={props.snapshot} />}</For>
            </Show>
        </>
    );
}
