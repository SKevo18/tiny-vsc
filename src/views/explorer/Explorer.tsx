import * as monaco from 'monaco-editor';
import { type Accessor, createEffect, createMemo, createSignal, For, on, onMount, Show } from 'solid-js';
import './explorer.css';
import { activeInput, inputPath, openFile } from '../../editor/editors';
import { executeCommand } from '../../lib/commands';
import { keybindingFor } from '../../lib/keybindings';
import { menuItems, resourceContext } from '../../lib/menus';
import { setting } from '../../lib/settings';
import { type MenuItem, showContextMenu } from '../../workbench/contextmenu';
import { decorationFor } from '../../workbench/decorations';
import { Button, Codicon, EmptyState, FileIcon, ViewSection } from '../../workbench/ui';
import { type ContainedView, registerSidebarView, registerView } from '../../workbench/views';
import { acceptPaths, carriesFiles, droppedPaths, FILES_MIME, nativeDropTarget, nativeFileDrag, startFileDrag } from '../../workbench/externalFiles';
import { workspace } from '../../workspace';
import { clipboard, commitEdit, compareSource, dropInto, editing, focused, moveInto, selection, setEditing, setFocused, setSelection, startCreate, startRename } from './actions';
import { allCollapsed, collapseAll, ensureRoot, expandAll, loadChildren, type Row, revealPath, setExpanded, type TreeNode, tree, visibleRows } from './model';

export type ExplorerSection = Omit<ContainedView, 'container'>;

/** Adds a collapsible section under the file tree, such as Outline or Timeline. Users can move it elsewhere. */
export function registerExplorerSection(section: ExplorerSection): () => void {
    return registerView({ ...section, container: 'explorer' });
}

type DisplayRow = Row | { edit: true; depth: number; mode: 'newFile' | 'newFolder' };

function rowMenu(event: MouseEvent, path: string, isDir: boolean) {
    if (!selection().includes(path)) setSelection([path]);
    setFocused(path);
    const k = keybindingFor;
    const context = resourceContext(path, isDir);
    const contributed = menuItems('explorer/context', context, [monaco.Uri.file(path), selection().map((p) => monaco.Uri.file(p))]);
    const extensionItems: MenuItem[] = contributed.length > 0 ? [{ separator: true }, ...contributed] : [];
    const copyAs = menuItems('explorer/context/copy', context, [path, isDir]);
    showContextMenu(event, [
        { label: 'New File...', run: () => startCreate('newFile') },
        { label: 'New Folder...', run: () => startCreate('newFolder') },
        { separator: true },
        { label: 'Open to the Side', disabled: isDir, run: () => executeCommand('explorer.openToSide') },
        { label: 'Reveal in Finder', run: () => executeCommand('revealFileInOS', path) },
        { label: 'Open in Integrated Terminal', run: () => executeCommand('explorer.openInTerminal') },
        { separator: true },
        { label: 'Find in Folder...', disabled: !isDir, run: () => executeCommand('explorer.findInFolder') },
        { separator: true },
        { label: 'Cut', keybinding: k('explorer.cut'), run: () => executeCommand('explorer.cut') },
        { label: 'Copy', keybinding: k('explorer.copy'), run: () => executeCommand('explorer.copy') },
        { label: 'Paste', keybinding: k('explorer.paste'), disabled: !clipboard(), run: () => executeCommand('explorer.paste') },
        { separator: true },
        { label: 'Select for Compare', disabled: isDir, run: () => executeCommand('explorer.selectForCompare') },
        { label: 'Compare with Selected', disabled: isDir || !compareSource(), run: () => executeCommand('explorer.compareWithSelected') },
        { separator: true },
        { label: 'Copy Path', run: () => executeCommand('copyFilePath', path) },
        { label: 'Copy Relative Path', run: () => executeCommand('copyRelativeFilePath', path) },
        ...(copyAs.length > 0 ? [{ label: 'Copy As', submenu: copyAs }] : []),
        { separator: true },
        { label: 'Open Timeline (Git History)', disabled: isDir, run: () => executeCommand('git.fileHistory', path) },
        { label: 'Show Local History', disabled: isDir, run: () => executeCommand('localHistory.show', path) },
        { separator: true },
        { label: 'Rename...', keybinding: k('explorer.rename'), run: () => startRename(path) },
        { label: 'Delete', keybinding: k('explorer.delete'), run: () => executeCommand('explorer.delete') },
        ...extensionItems,
    ]);
}

function InlineInput(props: { initial: string; depth: number; isFile: boolean }) {
    let input!: HTMLInputElement;
    onMount(() => {
        input.focus();
        const dot = props.initial.lastIndexOf('.');
        input.setSelectionRange(0, props.isFile && dot > 0 ? dot : props.initial.length);
    });
    let done = false;
    const finish = (commit: boolean) => {
        if (done) return;
        done = true;
        if (commit) void commitEdit(input.value);
        else setEditing(undefined);
    };
    return (
        <input
            ref={input}
            class="tree-inline-input"
            value={props.initial}
            spellcheck={false}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key !== 'Enter' && e.key !== 'Escape') return;
                // Finishing from the keyboard hands the focus back to the tree, like VS Code.
                const tree = input.closest<HTMLElement>('.file-tree');
                finish(e.key === 'Enter');
                tree?.focus();
            }}
            onBlur={() => finish(true)}
        />
    );
}

/** The first slot of a row. A file's icon takes the place of a folder's arrow, so the entries of one folder line up. */
function RowIcon(props: { file?: string; expanded?: boolean }) {
    const title = () => (props.expanded === undefined ? undefined : props.expanded ? 'Collapse' : 'Expand');
    return (
        <Show when={props.file === undefined} fallback={<FileIcon name={props.file ?? ''} />}>
            <span class="twistie">
                <Codicon name={props.expanded ? 'chevron-down' : 'chevron-right'} title={title()} />
            </span>
        </Show>
    );
}

/** Starts dragging explorer entries. On macOS they leave as real files, which other apps take, and come back as a file drop. */
function startEntryDrag(event: DragEvent, path: string): void {
    const paths = selection().includes(path) ? selection() : [path];
    if (nativeFileDrag) {
        event.preventDefault();
        startFileDrag(paths);
        return;
    }
    event.dataTransfer?.setData(FILES_MIME, JSON.stringify(paths));
    event.dataTransfer?.setData('text/plain', paths.join('\n'));
}

/** The folder a drag over the tree drops into, shown while the drag is over it. */
interface DropFolder {
    folder: Accessor<string | undefined>;
    set: (folder: string | undefined) => void;
}

/** Moves explorer entries dropped on a folder, or puts files dropped from outside into it. */
function dropOnFolder(event: DragEvent, folder: string): void {
    if (!acceptPaths(event)) return;
    event.stopPropagation();
    const data = event.dataTransfer?.getData(FILES_MIME);
    if (data) void moveInto(JSON.parse(data) as string[], folder);
    else if (carriesFiles(event)) void dropInto(droppedPaths(event), folder);
}

function TreeRow(props: { row: DisplayRow; onSelect: (path: string, event: MouseEvent) => void; drop: DropFolder }) {
    const indent = () => setting<number>('workbench.tree.indent');
    if ('edit' in props.row) {
        const row = props.row;
        return (
            <div class="tree-row editing" style={{ 'padding-left': `${row.depth * indent() + 8}px` }}>
                <RowIcon file={row.mode === 'newFile' ? 'file' : undefined} />
                <InlineInput initial="" depth={row.depth} isFile={row.mode === 'newFile'} />
            </div>
        );
    }
    const row = props.row;
    const node = row.node;
    const isDir = node.kind === 'dir';
    const decoration = createMemo(() => (setting<boolean>('git.decorations.enabled') ? decorationFor(node.path, isDir) : undefined));
    const renaming = () => editing()?.mode === 'rename' && editing()?.path === node.path;
    const label = () => row.chain.map((n) => n.name).join(' / ');
    // A file takes drops for the folder that holds it.
    const folder = isDir ? node.path : node.path.slice(0, node.path.length - node.name.length - 1);
    return (
        <div
            class="tree-row"
            classList={{
                selected: selection().includes(node.path),
                focused: focused() === node.path,
                cut: Boolean(clipboard()?.cut && clipboard()?.paths.includes(node.path)),
                faded: decoration()?.faded ?? false,
                'drop-target': isDir && props.drop.folder() === node.path,
            }}
            style={{ 'padding-left': `${row.depth * indent() + 8}px` }}
            title={[node.path, decoration()?.tooltip, ...entryIndicators(node).map((i) => i.title)].filter(Boolean).join('\n')}
            draggable={!renaming()}
            data-file-drop-target={nativeDropTarget((paths) => void dropInto(paths, folder))}
            onDragStart={(e) => startEntryDrag(e, node.path)}
            onDragOver={(e) => {
                if (!acceptPaths(e)) return;
                // The tree would take the drag for its root.
                e.stopPropagation();
                props.drop.set(folder);
            }}
            onDrop={(e) => {
                props.drop.set(undefined);
                dropOnFolder(e, folder);
            }}
            onClick={(e) => props.onSelect(node.path, e)}
            onDblClick={() => {
                // A double click keeps the tab open and moves the focus to the editor.
                if (!isDir) void openFile(node.path);
            }}
            onContextMenu={(e) => rowMenu(e, node.path, isDir)}
        >
            <RowIcon file={isDir ? undefined : node.name} expanded={node.expanded} />
            <Show when={renaming()} fallback={<span class="tree-label" style={{ color: decoration()?.color, 'text-decoration': decoration()?.strike ? 'line-through' : undefined }}>{label()}</span>}>
                <InlineInput initial={node.name} depth={row.depth} isFile={!isDir} />
            </Show>
            <Show when={!renaming() && decoration()?.badge}>
                <span class="tree-badge" style={{ color: decoration()?.color }}>
                    {decoration()?.badge}
                </span>
            </Show>
            <EntryIndicators node={node} />
        </div>
    );
}

interface Indicator {
    icon: string;
    title: string;
}

/** The markers of an entry for links and read-only files. Each has a tooltip that says what it means. */
export function entryIndicators(node: TreeNode): Indicator[] {
    const result: Indicator[] = [];
    if (node.symlink) {
        const target = node.symlinkTarget ?? 'an unknown target';
        if (node.kind === 'other') result.push({ icon: 'warning', title: `Broken symbolic link to ${target}` });
        else result.push({ icon: node.kind === 'dir' ? 'file-symlink-directory' : 'file-symlink-file', title: `Symbolic link to ${target}` });
    }
    if (node.kind === 'file' && (node.links ?? 1) > 1) result.push({ icon: 'link', title: `Hard link (${node.links} links)` });
    if (node.readonly && node.kind !== 'dir') result.push({ icon: 'lock', title: 'Read-only' });
    return result;
}

function EntryIndicators(props: { node: TreeNode }) {
    return (
        <For each={entryIndicators(props.node)}>
            {(indicator) => (
                <span class="tree-indicator" title={indicator.title} aria-label={indicator.title}>
                    <Codicon name={indicator.icon} />
                </span>
            )}
        </For>
    );
}

/** Arrow key navigation of the file tree, like VS Code's list widget. */
function treeKeyHandler(paths: () => string[], rowOf: (path: string) => Row | undefined, list: () => HTMLElement | undefined) {
    return (event: KeyboardEvent) => {
        if (editing()) return;
        const all = paths();
        const current = focused() ?? all[0];
        const index = all.indexOf(current ?? '');
        const node = current ? tree.nodes[current] : undefined;
        const focus = (path: string | undefined) => {
            if (!path) return;
            setFocused(path);
            setSelection([path]);
            list()?.querySelector('.tree-row.focused')?.scrollIntoView({ block: 'nearest' });
        };
        const depth = (path: string | undefined) => (path ? (rowOf(path)?.depth ?? 0) : 0);
        const handlers: Record<string, () => void> = {
            ArrowDown: () => focus(all[Math.min(all.length - 1, index + 1)]),
            ArrowUp: () => focus(all[Math.max(0, index - 1)]),
            ArrowRight: () => (node?.kind === 'dir' && !node.expanded ? void setExpanded(node.path, true) : focus(all[index + 1])),
            ArrowLeft: () => {
                if (node?.kind === 'dir' && node.expanded) void setExpanded(node.path, false);
                else focus(all.slice(0, index).findLast((p) => depth(p) < depth(current)));
            },
            ' ': () => node && (node.kind === 'dir' ? void setExpanded(node.path, !node.expanded) : void openFile(node.path, { preview: true, preserveFocus: true })),
            Home: () => focus(all[0]),
            End: () => focus(all.at(-1)),
        };
        if (event.metaKey && event.key === 'ArrowDown' && node?.kind === 'file') {
            void openFile(node.path);
        } else if (!event.metaKey && !event.ctrlKey && handlers[event.key]) {
            handlers[event.key]();
        } else {
            return;
        }
        event.preventDefault();
    };
}

function FileTree(props: { root: string }) {
    let list: HTMLDivElement | undefined;
    const [dropFolder, setDropFolder] = createSignal<string>();
    const drop: DropFolder = { folder: dropFolder, set: setDropFolder };
    const rows = createMemo<DisplayRow[]>(() => {
        const base: DisplayRow[] = visibleRows(props.root);
        const edit = editing();
        if (!edit || edit.mode === 'rename') return base;
        if (edit.path === props.root) return [{ edit: true, depth: 0, mode: edit.mode }, ...base];
        const index = base.findIndex((r) => 'node' in r && r.node.path === edit.path);
        const parent = base[index];
        if (index === -1 || !('node' in parent)) return base;
        return [...base.slice(0, index + 1), { edit: true, depth: parent.depth + 1, mode: edit.mode }, ...base.slice(index + 1)];
    });
    const paths = () => rows().flatMap((r) => ('node' in r ? [r.node.path] : []));
    const rowOf = (path: string) => rows().find((r): r is Row => 'node' in r && r.node.path === path);

    const select = (path: string, event: MouseEvent) => {
        const node = tree.nodes[path];
        if (event.metaKey || event.ctrlKey) {
            setSelection(selection().includes(path) ? selection().filter((p) => p !== path) : [...selection(), path]);
        } else if (event.shiftKey && focused()) {
            const all = paths();
            const [a, b] = [all.indexOf(focused() ?? ''), all.indexOf(path)].toSorted((x, y) => x - y);
            setSelection(all.slice(a, b + 1));
        } else {
            setSelection([path]);
            if (node?.kind === 'dir') void setExpanded(path, !node.expanded);
            else void openFile(path, { preview: true, preserveFocus: true });
        }
        setFocused(path);
    };

    const onKeyDown = treeKeyHandler(paths, rowOf, () => list);

    return (
        <div
            class="file-tree"
            classList={{ 'drop-target': dropFolder() === props.root }}
            ref={list}
            role="tree"
            tabIndex={0}
            data-context="explorerFocus filesExplorerFocus"
            data-file-drop-target={nativeDropTarget((paths) => void dropInto(paths, props.root))}
            onKeyDown={onKeyDown}
            onContextMenu={(e) => {
                if (e.target === e.currentTarget) {
                    setFocused(undefined);
                    setSelection([]);
                    rowMenu(e, props.root, true);
                }
            }}
            onDragOver={(e) => acceptPaths(e) && setDropFolder(props.root)}
            onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setDropFolder(undefined)}
            onDrop={(e) => {
                setDropFolder(undefined);
                dropOnFolder(e, props.root);
            }}
            onClick={(e) => {
                if (e.target === e.currentTarget) setSelection([]);
            }}
        >
            <For each={rows()}>{(row) => <TreeRow row={row} onSelect={select} drop={drop} />}</For>
        </div>
    );
}

/** The folder tree, a view of the Explorer. With no folder open it offers to open one. */
function FolderView() {
    createEffect(() => {
        const root = workspace()?.root;
        if (root) ensureRoot(root);
    });
    createEffect(
        on(activeInput, (input) => {
            const root = workspace()?.root;
            const path = input ? inputPath(input) : undefined;
            if (!root || !path || !setting<boolean>('explorer.autoReveal') || input?.kind === 'diff') return;
            void revealPath(root, path).then(() => {
                setFocused(path);
                setSelection([path]);
                queueMicrotask(() => document.querySelector('.file-tree .tree-row.focused')?.scrollIntoView({ block: 'nearest' }));
            });
        }),
    );
    return (
        <Show
            when={workspace()}
            fallback={
                <ViewSection id="folder" title="No Folder Opened" grow>
                    <EmptyState>
                        <p>You have not yet opened a folder.</p>
                        <Button onClick={() => executeCommand('workbench.action.files.openFolder')}>Open Folder</Button>
                    </EmptyState>
                </ViewSection>
            }
        >
            {(ws) => (
                <ViewSection
                    id="folder"
                    title={ws().name}
                    grow
                    actions={[
                        { icon: 'new-file', title: 'New File...', run: () => startCreate('newFile') },
                        { icon: 'new-folder', title: 'New Folder...', run: () => startCreate('newFolder') },
                        { icon: 'refresh', title: 'Refresh Explorer', run: () => Object.values(tree.nodes).forEach((n) => n.children && void loadChildren(n.path)) },
                        { icon: 'collapse-all', title: 'Collapse Folders in Explorer', hidden: () => allCollapsed(ws().root), run: () => collapseAll(ws().root) },
                        { icon: 'expand-all', title: 'Expand Folders in Explorer', hidden: () => !allCollapsed(ws().root), run: () => void expandAll(ws().root) },
                    ]}
                >
                    <FileTree root={ws().root} />
                </ViewSection>
            )}
        </Show>
    );
}

/** Registers the Explorer container and its folder tree. The tree is a view like the others, so users can move it. */
export function registerExplorer(): void {
    registerSidebarView({ id: 'explorer', title: 'Explorer', icon: 'files', order: 0, hasViews: true, command: 'workbench.view.explorer' });
    registerView({ id: 'folder', title: 'Folders', icon: 'files', order: 0, container: 'explorer', component: FolderView });
}
