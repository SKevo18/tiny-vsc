import * as monaco from 'monaco-editor';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { copyToClipboard } from '../lib/clipboard';
import { executeCommand } from '../lib/commands';
import { keybindingFor } from '../lib/keybindings';
import { menuActions, menuItems, resourceContext } from '../lib/menus';
import { basename, dirname, isAbsolute, relative } from '../lib/paths';
import { type MenuItem, showContextMenu } from '../workbench/contextmenu';
import { Codicon, FileIcon, Toolbar } from '../workbench/ui';
import { acceptFiles, carriesFiles, droppedPaths, openDropped, TAB_PATH_MIME } from '../workbench/externalFiles';
import { workspaceRoot } from '../workspace';
import { getDocument } from './documents';
import { activateInput, closeEditor, closeEditors, type EditorGroup, type EditorInput, inputPath, inputTitle, moveEditor, pinEditor, splitGroup } from './editors';

export const TAB_MIME = 'application/x-tiny-vsc-tab';

function tabLabels(inputs: EditorInput[]): Map<string, string | undefined> {
    const byTitle = Map.groupBy(inputs, inputTitle);
    const out = new Map<string, string | undefined>();
    for (const input of inputs) {
        const path = inputPath(input);
        const duplicate = (byTitle.get(inputTitle(input))?.length ?? 0) > 1;
        const collision = path ? basename(dirname(path)) : input.kind === 'virtual' ? input.description : undefined;
        out.set(input.id, duplicate && collision ? collision : input.kind === 'diff' ? input.description : undefined);
    }
    return out;
}

function tabMenu(event: MouseEvent, group: EditorGroup, input: EditorInput, index: number) {
    const path = inputPath(input);
    const root = workspaceRoot();
    const copyAs = path ? menuItems('editor/title/context/copy', resourceContext(path, false), [path, false]) : [];
    showContextMenu(event, [
        { label: 'Close', keybinding: keybindingFor('workbench.action.closeActiveEditor'), run: () => closeEditor(group.id, input.id) },
        { label: 'Close Others', run: () => closeEditors(group.id, (i) => i.id !== input.id) },
        { label: 'Close to the Right', run: () => closeEditors(group.id, (_, i) => i > index) },
        { label: 'Close Saved', run: () => closeEditors(group.id, (i) => i.kind !== 'file' || !getDocument(i.path)?.dirty()) },
        { label: 'Close All', run: () => closeEditors(group.id, () => true) },
        { separator: true },
        { label: 'Copy Path', disabled: !path, run: () => path && copyToClipboard(path) },
        { label: 'Copy Relative Path', disabled: !path || !root, run: () => path && root && copyToClipboard(relative(root, path) ?? path) },
        ...(copyAs.length > 0 ? [{ label: 'Copy As', submenu: copyAs }] : []),
        { separator: true },
        { label: 'Reveal in Explorer View', disabled: !path, run: () => executeCommand('workbench.files.action.showActiveFileInExplorer', path) },
        { label: 'Reveal in Finder', disabled: !path, run: () => executeCommand('revealFileInOS', path) },
        { separator: true },
        { label: 'Keep Open', disabled: group.previewId !== input.id, run: () => pinEditor(group.id, input.id) },
        { label: 'Split Right', run: () => splitGroup(group.id) },
        { separator: true },
        { label: 'Open Timeline (Git History)', disabled: !path, run: () => executeCommand('git.fileHistory', path) },
        { label: 'Show Local History', disabled: !path, run: () => executeCommand('localHistory.show', path) },
    ]);
}

function Tab(props: { group: EditorGroup; input: EditorInput; index: number; description: string | undefined }) {
    const active = () => props.group.activeId === props.input.id;
    const preview = () => props.group.previewId === props.input.id;
    const dirty = () => props.input.kind === 'file' && (getDocument(props.input.path)?.dirty() ?? false);
    const [dropTarget, setDropTarget] = createSignal(false);
    return (
        <div
            class="tab"
            classList={{ active: active(), preview: preview(), dirty: dirty(), 'drop-target': dropTarget() }}
            title={inputPath(props.input) ?? (props.input.kind === 'virtual' ? props.input.uri : props.input.kind === 'webview' && props.input.resource ? props.input.resource : inputTitle(props.input))}
            draggable={true}
            onDragStart={(e) => {
                if (!e.dataTransfer) return;
                e.dataTransfer.setData(TAB_MIME, JSON.stringify({ groupId: props.group.id, inputId: props.input.id }));
                const path = inputPath(props.input);
                if (path && isAbsolute(path)) e.dataTransfer.setData(TAB_PATH_MIME, path);
            }}
            onDragOver={(e) => {
                if (!e.dataTransfer?.types.includes(TAB_MIME)) return;
                e.preventDefault();
                setDropTarget(true);
            }}
            onDragLeave={() => setDropTarget(false)}
            onDrop={(e) => {
                setDropTarget(false);
                const data = e.dataTransfer?.getData(TAB_MIME);
                if (!data) return;
                e.preventDefault();
                e.stopPropagation();
                const { groupId, inputId } = JSON.parse(data) as { groupId: number; inputId: string };
                moveEditor(groupId, inputId, props.group.id, props.index);
            }}
            onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
            }}
            onClick={() => activateInput(props.group.id, props.input.id)}
            onDblClick={() => pinEditor(props.group.id, props.input.id)}
            onAuxClick={(e) => {
                if (e.button === 1) void closeEditor(props.group.id, props.input.id);
            }}
            onContextMenu={(e) => tabMenu(e, props.group, props.input, props.index)}
        >
            <Show when={props.input.kind === 'webview' ? props.input : undefined}>
                {(webview) => (
                    <Show when={webview().icon} fallback={<Codicon name="preview" class="tab-icon" />}>
                        {(icon) => <img class="tab-icon tab-image-icon" src={document.body.classList.contains('vs') ? icon().light : icon().dark} alt="" />}
                    </Show>
                )}
            </Show>
            <Show when={props.input.kind === 'page' ? props.input : undefined} fallback={props.input.kind === 'webview' ? null : <FileIcon name={props.input.kind === 'virtual' ? props.input.name : basename(inputPath(props.input) ?? inputTitle(props.input))} />}>
                {(page) => <Codicon name={page().icon ?? 'preview'} class="tab-icon" />}
            </Show>
            <span class="tab-label">{inputTitle(props.input)}</span>
            <Show when={props.description}>
                <span class="tab-description">{props.description}</span>
            </Show>
            <button
                type="button"
                class="tab-close"
                title="Close"
                onClick={(e) => {
                    e.stopPropagation();
                    void closeEditor(props.group.id, props.input.id);
                }}
            >
                <Codicon name={dirty() ? 'circle-filled' : 'close'} />
            </button>
        </div>
    );
}

export function TabBar(props: { group: EditorGroup }) {
    const labels = createMemo(() => tabLabels(props.group.inputs));
    const activePath = createMemo(() => {
        const input = props.group.inputs.find((i) => i.id === props.group.activeId);
        return input ? inputPath(input) : undefined;
    });
    const titleContext = () => {
        const path = activePath();
        return path ? resourceContext(path, false) : {};
    };
    const titleArgs = () => {
        const path = activePath();
        return path ? [monaco.Uri.file(path)] : [];
    };
    const moreActions = (): MenuItem[] => {
        const contributed = menuItems('editor/title', titleContext(), titleArgs(), true);
        return [
            { label: 'Close All', run: () => closeEditors(props.group.id, () => true) },
            { label: 'Close Saved', run: () => closeEditors(props.group.id, (i) => i.kind !== 'file' || !getDocument(i.path)?.dirty()) },
            ...(contributed.length > 0 ? [{ separator: true }, ...contributed] : []),
        ];
    };
    return (
        <div class="tabs-and-actions">
            <div
                class="tabs"
                onWheel={(e) => {
                    if (e.deltaY !== 0 && e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
                }}
                onDblClick={(e) => {
                    if (e.target === e.currentTarget) void executeCommand('workbench.action.files.newUntitledFile');
                }}
                onDragOver={(e) => acceptFiles(e) || (e.dataTransfer?.types.includes(TAB_MIME) && e.preventDefault())}
                onDrop={(e) => {
                    if (carriesFiles(e)) {
                        e.preventDefault();
                        void openDropped(droppedPaths(e), props.group.id);
                        return;
                    }
                    const data = e.dataTransfer?.getData(TAB_MIME);
                    if (!data) return;
                    const { groupId, inputId } = JSON.parse(data) as { groupId: number; inputId: string };
                    moveEditor(groupId, inputId, props.group.id, props.group.inputs.length);
                }}
            >
                <For each={props.group.inputs}>{(input, index) => <Tab group={props.group} input={input} index={index()} description={labels().get(input.id)} />}</For>
            </div>
            <Toolbar
                class="editor-actions"
                actions={[
                    ...menuActions('editor/title', titleContext(), 'navigation', titleArgs()),
                    { icon: 'split-horizontal', title: 'Split Editor Right', run: () => splitGroup(props.group.id) },
                    { icon: 'ellipsis', title: 'More Actions...', run: (e) => showContextMenu(e, moreActions()) },
                ]}
            />
        </div>
    );
}
