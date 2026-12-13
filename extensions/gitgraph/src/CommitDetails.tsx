import { createMemo, createResource, For, Show } from 'solid-js';
import { type ChangedFile, type CommitDetails as Details, commitDetails, type RefName } from '@ext/git/src/api';
import { openFile } from '@/editor/editors';
import { copyToClipboard } from '@/lib/clipboard';
import { formatDate, fromNow, pluralize } from '@/lib/format';
import { basename, dirname, join } from '@/lib/paths';
import { showContextMenu } from '@/workbench/contextmenu';
import { Codicon, EmptyState, FileIcon, ProgressBar, Toolbar } from '@/workbench/ui';
import { compareWithWorkingTree, openCommitFileDiff } from './actions';
import { shortHash } from './git';
import { RefBadges } from './GraphRow';

const STATUS_COLORS: Record<string, string> = {
    A: 'var(--vscode-gitDecoration-addedResourceForeground)',
    M: 'var(--vscode-gitDecoration-modifiedResourceForeground)',
    D: 'var(--vscode-gitDecoration-deletedResourceForeground)',
    R: 'var(--vscode-gitDecoration-renamedResourceForeground)',
    C: 'var(--vscode-gitDecoration-renamedResourceForeground)',
    T: 'var(--vscode-gitDecoration-modifiedResourceForeground)',
};

function Person(props: { label: string; name: string; email: string; time: number }) {
    return (
        <div class="commit-details-field">
            <span class="commit-details-key">{props.label}</span>
            <span class="selectable">
                {props.name} <span class="muted">&lt;{props.email}&gt;</span>
                <span class="muted" title={fromNow(props.time)}>
                    {' '}
                    {formatDate(props.time)}
                </span>
            </span>
        </div>
    );
}

function FileRow(props: { root: string; details: Details; file: ChangedFile }) {
    const open = () => void openCommitFileDiff(props.root, props.details.hash, props.details.parents[0], props.file);
    const dir = () => dirname(props.file.path);
    const menu = (event: MouseEvent) =>
        showContextMenu(event, [
            { label: 'Open Changes', run: open },
            { label: 'Open File', disabled: props.file.status === 'D', run: () => openFile(join(props.root, ...props.file.path.split('/'))) },
            { separator: true },
            { label: 'Copy Relative Path', run: () => copyToClipboard(props.file.path) },
        ]);
    return (
        <div class="list-row commit-file" onClick={open} onContextMenu={menu} title={props.file.origPath ? `${props.file.path} (renamed from ${props.file.origPath})` : props.file.path}>
            <FileIcon name={basename(props.file.path)} />
            <span class="commit-file-name">{basename(props.file.path)}</span>
            <span class="commit-file-dir muted">{dir() === '.' || dir() === props.file.path ? '' : dir()}</span>
            <span class="commit-file-stats">
                <Show when={!props.file.binary} fallback={<span class="muted">binary</span>}>
                    <span class="added">+{props.file.additions}</span>
                    <span class="deleted">-{props.file.deletions}</span>
                </Show>
            </span>
            <span class="commit-file-status" style={{ color: STATUS_COLORS[props.file.status] ?? 'inherit' }}>
                {props.file.status}
            </span>
        </div>
    );
}

function DetailsBody(props: { root: string; details: Details; refs: RefName[]; color: number; onSelect: (hash: string) => void; onRefMenu: (event: MouseEvent, ref: RefName) => void }) {
    const totals = createMemo(() => props.details.files.reduce((sum, f) => ({ add: sum.add + f.additions, del: sum.del + f.deletions }), { add: 0, del: 0 }));
    const lines = createMemo(() => props.details.message.split('\n'));
    return (
        <div class="commit-details-body">
            <div class="commit-details-info">
                <div class="commit-details-subject selectable">{lines()[0]}</div>
                <Show when={lines().slice(1).join('\n').trim()}>{(body) => <pre class="commit-details-message selectable">{body()}</pre>}</Show>
                <Show when={props.refs.length > 0}>
                    <div class="commit-details-refs">
                        <RefBadges refs={props.refs} color={props.color} onMenu={props.onRefMenu} />
                    </div>
                </Show>
                <div class="commit-details-field">
                    <span class="commit-details-key">Commit</span>
                    <span class="selectable mono">{props.details.hash}</span>
                </div>
                <div class="commit-details-field">
                    <span class="commit-details-key">{props.details.parents.length > 1 ? 'Parents' : 'Parent'}</span>
                    <span>
                        <Show when={props.details.parents.length > 0} fallback={<span class="muted">none (root commit)</span>}>
                            <For each={props.details.parents}>
                                {(parent) => (
                                    <a
                                        class="commit-details-link mono"
                                        href="#"
                                        onClick={(e) => {
                                            e.preventDefault();
                                            props.onSelect(parent);
                                        }}
                                    >
                                        {shortHash(parent)}
                                    </a>
                                )}
                            </For>
                        </Show>
                    </span>
                </div>
                <Person label="Author" name={props.details.author} email={props.details.email} time={props.details.time} />
                <Show when={props.details.committer !== props.details.author || props.details.commitTime !== props.details.time}>
                    <Person label="Committer" name={props.details.committer} email={props.details.committerEmail} time={props.details.commitTime} />
                </Show>
            </div>
            <div class="commit-details-files">
                <div class="commit-details-files-header">
                    {pluralize(props.details.files.length, 'file')} changed
                    <span class="added">+{totals().add}</span>
                    <span class="deleted">-{totals().del}</span>
                </div>
                <div class="list commit-details-file-list">
                    <For each={props.details.files}>{(file) => <FileRow root={props.root} details={props.details} file={file} />}</For>
                </div>
            </div>
        </div>
    );
}

export function CommitDetailsPane(props: {
    root: string;
    hash: string;
    refs: RefName[];
    color: number;
    onSelect: (hash: string) => void;
    onClose: () => void;
    onRefMenu: (event: MouseEvent, ref: RefName) => void;
}) {
    const [details] = createResource(
        () => [props.root, props.hash] as const,
        ([root, hash]) => commitDetails(root, hash),
    );
    return (
        <div class="commit-details">
            <div class="commit-details-header">
                <Codicon name="git-commit" />
                <span class="commit-details-title">Commit {shortHash(props.hash)}</span>
                <Toolbar
                    actions={[
                        { icon: 'git-compare', title: 'Compare with Working Tree', run: () => void compareWithWorkingTree(props.root, props.hash) },
                        { icon: 'copy', title: 'Copy Commit Hash', run: () => void copyToClipboard(props.hash) },
                        { icon: 'close', title: 'Close', run: () => props.onClose() },
                    ]}
                />
            </div>
            <ProgressBar active={details.loading} />
            <Show when={!details.error} fallback={<EmptyState>Could not load commit {shortHash(props.hash)}.</EmptyState>}>
                <Show when={details.latest}>{(d) => <DetailsBody root={props.root} details={d()} refs={props.refs} color={props.color} onSelect={props.onSelect} onRefMenu={props.onRefMenu} />}</Show>
            </Show>
        </div>
    );
}
