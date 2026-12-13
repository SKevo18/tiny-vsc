import { createSignal, For, Show } from 'solid-js';
import { copyToClipboard } from '@/lib/clipboard';
import { basename } from '@/lib/paths';
import { showContextMenu } from '@/workbench/contextmenu';
import { notify } from '@/workbench/notifications';
import { Codicon, ViewSection } from '@/workbench/ui';
import { focus, focusFrame, sessions } from './manager';
import type { StackFrame } from './protocol';
import type { DebugSession, ThreadInfo } from './session';

const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());

function toggleCollapsed(key: string) {
    const next = new Set(collapsed());
    if (!next.delete(key)) next.add(key);
    setCollapsed(next);
}

function pausedLabel(thread: ThreadInfo): string {
    if (!thread.stopped) return 'Running';
    const reason = thread.reason ? `Paused on ${thread.reason}` : 'Paused';
    return thread.description && thread.reason === 'exception' ? `${reason}: ${thread.description}` : reason;
}

function FrameRow(props: { session: DebugSession; thread: ThreadInfo; frame: StackFrame; depth: number }) {
    const selected = () => focus()?.session === props.session && focus()?.frameId === props.frame.id;
    const subtle = () => props.frame.presentationHint === 'subtle' || props.frame.source?.presentationHint === 'deemphasize';
    const location = () => (props.frame.source?.name ?? (props.frame.source?.path ? basename(props.frame.source.path) : '')) + (props.frame.line ? `:${props.frame.line}` : '');
    return (
        <div
            class="tree-row debug-frame"
            classList={{ selected: selected(), subtle: subtle(), label: props.frame.presentationHint === 'label' }}
            style={{ 'padding-left': `${props.depth * 8 + 20}px` }}
            title={props.frame.source?.path ? `${props.frame.name} (${props.frame.source.path}:${props.frame.line})` : props.frame.name}
            onClick={() => focusFrame(props.session, props.thread.id, props.frame.id, true)}
            onContextMenu={(e) =>
                showContextMenu(e, [
                    { label: 'Copy Call Stack', run: () => copyToClipboard(props.thread.frames.map((f) => `${f.name} (${f.source?.path ?? ''}:${f.line})`).join('\n')) },
                    { label: 'Restart Frame', disabled: !props.session.capabilities().supportsRestartFrame, run: () => props.session.request('restartFrame', { frameId: props.frame.id }).catch((err: unknown) => notify.error(err)) },
                ])
            }
        >
            <span class="debug-frame-name">{props.frame.name}</span>
            <span class="debug-frame-location">{location()}</span>
        </div>
    );
}

function ThreadRows(props: { session: DebugSession; thread: ThreadInfo; depth: number }) {
    const key = () => `${props.session.id}:${props.thread.id}`;
    const open = () => !collapsed().has(key());
    const more = () => (props.thread.totalFrames ?? 0) > props.thread.frames.length;
    return (
        <>
            <div
                class="tree-row debug-thread"
                style={{ 'padding-left': `${props.depth * 8 + 4}px` }}
                onClick={() => {
                    toggleCollapsed(key());
                    if (props.thread.stopped && props.thread.frames.length === 0) void props.session.fetchFrames(props.thread.id).catch((err: unknown) => notify.error(err));
                }}
            >
                <span class="twistie">
                    <Show when={props.thread.stopped}>
                        <Codicon name={open() ? 'chevron-down' : 'chevron-right'} />
                    </Show>
                </span>
                <span class="debug-thread-name">{props.thread.name}</span>
                <span class="debug-state-label">{pausedLabel(props.thread)}</span>
            </div>
            <Show when={open()}>
                <For each={props.thread.frames}>{(frame) => <FrameRow session={props.session} thread={props.thread} frame={frame} depth={props.depth} />}</For>
                <Show when={more()}>
                    <div class="tree-row debug-load-more" style={{ 'padding-left': `${props.depth * 8 + 20}px` }} onClick={() => void props.session.fetchFrames(props.thread.id)}>
                        Load More Stack Frames
                    </div>
                </Show>
            </Show>
        </>
    );
}

function SessionRows(props: { session: DebugSession; showRow: boolean }) {
    const depth = () => (props.showRow ? 1 : 0);
    return (
        <>
            <Show when={props.showRow}>
                <div class="tree-row debug-session-row" style={{ 'padding-left': '4px' }} onClick={() => focusFrame(props.session, undefined, undefined, false)}>
                    <span class="twistie">
                        <Codicon name="chevron-down" />
                    </span>
                    <span class="debug-thread-name">{props.session.processName() ?? props.session.name}</span>
                    <span class="debug-state-label">{props.session.state() === 'stopped' ? 'Paused' : props.session.state() === 'initializing' ? 'Initializing' : 'Running'}</span>
                </div>
            </Show>
            <For each={props.session.threads()}>{(thread) => <ThreadRows session={props.session} thread={thread} depth={depth()} />}</For>
        </>
    );
}

export function CallStackSection() {
    const multiple = () => sessions().length > 1;
    const label = () => {
        const session = focus()?.session;
        return session?.state() === 'stopped' ? 'Paused' : session ? 'Running' : undefined;
    };
    return (
        <ViewSection title="Call Stack" badge={label()}>
            <div class="debug-tree">
                <For each={sessions()}>{(session) => <SessionRows session={session} showRow={multiple()} />}</For>
            </div>
        </ViewSection>
    );
}
