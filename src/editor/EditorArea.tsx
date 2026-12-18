import { createSignal, For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { executeCommand } from '../lib/commands';
import { keybindingFor } from '../lib/keybindings';
import { KeybindingLabel } from '../workbench/ui';
import { workspace } from '../workspace';
import { CodeEditor } from './CodeEditor';
import { DiffEditorView } from './DiffEditor';
import { type EditorGroup, type EditorInput, editorState, inputPath, moveEditor, openFile, setActiveGroup } from './editors';
import { ImageViewer } from './ImageViewer';
import { pageComponent } from './pages';
import { TAB_MIME, TabBar } from './Tabs';
import { webviewEditorComponent } from './webviewEditors';
import { Breadcrumbs } from './Breadcrumbs';
import { acceptFiles, carriesFiles, droppedPaths, FILES_MIME, nativeDropTarget, openDropped } from '../workbench/externalFiles';

function Watermark() {
    const entries = () => [
        { label: 'Show All Commands', command: 'workbench.action.showCommands' },
        { label: 'Go to File', command: 'workbench.action.quickOpen' },
        { label: 'Search Everywhere', keys: '⇧ ⇧' },
        { label: 'Find in Files', command: 'workbench.action.findInFiles' },
        { label: 'Toggle Terminal', command: 'workbench.action.terminal.toggleTerminal' },
        ...(workspace() ? [{ label: 'Commit Graph', command: 'git.showGraph' }] : [{ label: 'Open Folder', command: 'workbench.action.files.openFolder' }]),
    ];
    return (
        <div class="watermark">
            <img src="/logo.svg" alt="" class="watermark-logo" />
            <div class="watermark-entries">
                <For each={entries()}>
                    {(entry) => (
                        <button type="button" class="watermark-entry" onClick={() => entry.command && executeCommand(entry.command)}>
                            <span>{entry.label}</span>
                            <KeybindingLabel keys={entry.keys ?? (entry.command ? keybindingFor(entry.command) : undefined)} />
                        </button>
                    )}
                </For>
            </div>
        </div>
    );
}

function NonTextInput(props: { input: EditorInput; group: EditorGroup; visible: boolean }) {
    const input = props.input;
    if (input.kind === 'diff') return <DiffEditorView input={input} visible={props.visible} />;
    if (input.kind === 'image') return <ImageViewer path={input.path} visible={props.visible} />;
    if (input.kind === 'webview') {
        const component = webviewEditorComponent();
        return <div class="page-host" style={{ display: props.visible ? 'flex' : 'none' }}>{component ? <Dynamic component={component} input={input} groupId={props.group.id} /> : null}</div>;
    }
    if (input.kind !== 'page') return null;
    const component = pageComponent(input.page);
    return (
        <div class="page-host" style={{ display: props.visible ? 'flex' : 'none' }}>
            <Show when={component} fallback={<div class="empty-state">Unknown page {input.page}</div>}>
                {(page) => <Dynamic component={page()} props={input.props ?? {}} groupId={props.group.id} inputId={input.id} />}
            </Show>
        </div>
    );
}

function onDropFiles(event: DragEvent, group: EditorGroup) {
    const tab = event.dataTransfer?.getData(TAB_MIME);
    if (tab) {
        const { groupId, inputId } = JSON.parse(tab) as { groupId: number; inputId: string };
        moveEditor(groupId, inputId, group.id, group.inputs.length);
        return;
    }
    const files = event.dataTransfer?.getData(FILES_MIME);
    if (files) for (const path of JSON.parse(files) as string[]) void openFile(path, { groupId: group.id });
    else if (carriesFiles(event)) void openDropped(droppedPaths(event), group.id);
}

/**
 * Makes a group's content take dropped tabs, explorer entries and files from outside. It listens in the capture
 * phase, ahead of Monaco, which would otherwise insert a dropped file as text.
 */
function dropTarget(element: HTMLElement, group: () => EditorGroup, setDropping: (on: boolean) => void): void {
    const takes = (event: DragEvent) => acceptFiles(event) || Boolean(event.dataTransfer?.types.some((t) => t === TAB_MIME || t === FILES_MIME));
    element.addEventListener(
        'dragover',
        (event) => {
            if (!takes(event)) return;
            event.preventDefault();
            event.stopPropagation();
            setDropping(true);
        },
        true,
    );
    element.addEventListener(
        'drop',
        (event) => {
            if (!takes(event)) return;
            event.preventDefault();
            event.stopPropagation();
            setDropping(false);
            onDropFiles(event, group());
        },
        true,
    );
}

function EditorGroupView(props: { group: EditorGroup }) {
    const active = () => props.group.inputs.find((i) => i.id === props.group.activeId);
    const fileInput = () => {
        const input = active();
        return input?.kind === 'file' || input?.kind === 'virtual' ? input : undefined;
    };
    const others = () => props.group.inputs.filter((i) => i.kind !== 'file' && i.kind !== 'virtual');
    const [dropping, setDropping] = createSignal(false);
    const breadcrumbPath = () => {
        const input = active();
        return input && input.kind !== 'page' ? inputPath(input) : undefined;
    };
    return (
        <div
            class="editor-group"
            classList={{ active: editorState.activeGroupId === props.group.id, empty: props.group.inputs.length === 0 }}
            data-file-drop-target={nativeDropTarget((paths) => void openDropped(paths, props.group.id))}
            onMouseDown={() => setActiveGroup(props.group.id)}
        >
            <Show when={props.group.inputs.length > 0}>
                <TabBar group={props.group} />
            </Show>
            <Show when={breadcrumbPath()}>{(path) => <Breadcrumbs path={path()} />}</Show>
            <div
                class="editor-content"
                classList={{ dropping: dropping() }}
                ref={(element) => dropTarget(element, () => props.group, setDropping)}
                onDragLeave={() => setDropping(false)}
            >
                <CodeEditor groupId={props.group.id} input={fileInput()} visible={Boolean(fileInput())} />
                <For each={others()}>{(input) => <NonTextInput input={input} group={props.group} visible={props.group.activeId === input.id} />}</For>
                <Show when={props.group.inputs.length === 0}>
                    <Watermark />
                </Show>
            </div>
        </div>
    );
}

export function EditorArea() {
    return (
        <div class="editor-area">
            <For each={editorState.groups}>
                {(group, index) => (
                    <>
                        <Show when={index() > 0}>
                            <div class="editor-group-separator" />
                        </Show>
                        <EditorGroupView group={group} />
                    </>
                )}
            </For>
        </div>
    );
}
