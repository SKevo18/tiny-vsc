import { type ChangedFile, type Commit, configGet, GitError, git, gitRaw, mergeDiffStats, type RefName, remotes } from '@ext/git/src/api';
import { reportGitError } from '@ext/git/src/repository';
import { type DiffSide, diffInput, openEditor } from '@/editor/editors';
import { copyToClipboard } from '@/lib/clipboard';
import { executeCommand } from '@/lib/commands';
import { basename, join } from '@/lib/paths';
import { type MenuItem, showContextMenu } from '@/workbench/contextmenu';
import { confirm, showDialog } from '@/workbench/dialog';
import { notify } from '@/workbench/notifications';
import { showInputBox, showQuickPick } from '@/workbench/quickinput';
import type { BranchRef } from './api';
import { branchMenuContributions, refOfBadge } from './decorations';
import { findRepository, runGitCommand, shortHash } from './git';
import { UNCOMMITTED } from './model';

const validRefName = (value: string) => (!value.trim() ? 'Enter a name' : /[\s~^:?*[\\]|\.\.|@\{|\/$|\.lock$|^-/.test(value) ? 'Not a valid git ref name' : undefined);

async function localBranchExists(root: string, name: string): Promise<boolean> {
    return (await gitRaw(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
}

/** Splits `origin/feature/x` into the remote and the branch on it. */
async function splitRemoteBranch(root: string, name: string): Promise<{ remote: string; branch: string }> {
    const names = (await remotes(root)).map((r) => r.name).toSorted((a, b) => b.length - a.length);
    const remote = names.find((r) => name.startsWith(`${r}/`)) ?? name.split('/')[0];
    return { remote, branch: name.slice(remote.length + 1) };
}

async function defaultRemote(root: string, branch?: string): Promise<string | undefined> {
    const configured = branch ? await configGet(root, `branch.${branch}.remote`) : undefined;
    if (configured) return configured;
    const names = (await remotes(root)).map((r) => r.name);
    return names.includes('origin') ? 'origin' : names[0];
}

export function checkoutCommit(root: string, hash: string): Promise<boolean> {
    return runGitCommand(root, 'Checking out', ['checkout', '--detach', hash]);
}

export async function checkoutBranch(root: string, name: string, remote = false): Promise<boolean> {
    if (!remote) return runGitCommand(root, 'Checking out', ['switch', name]);
    const { branch } = await splitRemoteBranch(root, name);
    if (await localBranchExists(root, branch)) return runGitCommand(root, 'Checking out', ['switch', branch]);
    return runGitCommand(root, 'Checking out', ['switch', '--track', name]);
}

export async function createBranch(root: string, at = 'HEAD'): Promise<void> {
    const name = await showInputBox({ prompt: `Branch name (from ${at === 'HEAD' ? 'HEAD' : shortHash(at)})`, placeholder: 'feature/my-change', validate: validRefName });
    if (!name) return;
    const { button } = await showDialog({ message: `Create branch ${name}?`, buttons: ['Create and Checkout', 'Create'], cancel: 'Cancel' });
    if (!button) return;
    const args = button === 'Create' ? ['branch', name, at] : ['switch', '-c', name, at];
    await runGitCommand(root, 'Creating branch', args);
}

export async function createTag(root: string, at = 'HEAD'): Promise<void> {
    const name = await showInputBox({ prompt: `Tag name (at ${at === 'HEAD' ? 'HEAD' : shortHash(at)})`, placeholder: 'v1.0.0', validate: validRefName });
    if (!name) return;
    const message = await showInputBox({ prompt: 'Tag message. Leave empty for a lightweight tag.', placeholder: 'Message' });
    if (message === undefined) return;
    await runGitCommand(root, 'Creating tag', message ? ['tag', '-a', name, '-m', message, at] : ['tag', name, at]);
}

export function cherryPick(root: string, commit: Commit): Promise<boolean> {
    return runGitCommand(root, 'Cherry-picking', ['cherry-pick', ...(commit.parents.length > 1 ? ['-m', '1'] : []), commit.hash]);
}

export function revertCommit(root: string, commit: Commit): Promise<boolean> {
    return runGitCommand(root, 'Reverting', ['revert', '--no-edit', ...(commit.parents.length > 1 ? ['-m', '1'] : []), commit.hash]);
}

export async function resetTo(root: string, hash: string, mode: 'soft' | 'mixed' | 'hard'): Promise<void> {
    if (mode === 'hard' && !(await confirm(`Reset the current branch to ${shortHash(hash)} and discard all changes?`, 'Uncommitted changes and commits after this one are lost.', 'Reset'))) return;
    await runGitCommand(root, 'Resetting', ['reset', `--${mode}`, hash]);
}

export async function mergeIntoCurrent(root: string, ref: string, label = ref): Promise<void> {
    if (!(await confirm(`Merge ${label} into the current branch?`, undefined, 'Merge'))) return;
    await runGitCommand(root, 'Merging', ['merge', '--no-edit', ref]);
}

export async function rebaseOnto(root: string, ref: string, label = ref): Promise<void> {
    if (!(await confirm(`Rebase the current branch onto ${label}?`, undefined, 'Rebase'))) return;
    await runGitCommand(root, 'Rebasing', ['rebase', ref]);
}

export async function renameBranch(root: string, name: string): Promise<void> {
    const next = await showInputBox({ prompt: `Rename branch ${name}`, value: name, validate: validRefName });
    if (!next || next === name) return;
    await runGitCommand(root, 'Renaming branch', ['branch', '-m', name, next]);
}

export async function deleteBranch(root: string, name: string, remote = false): Promise<void> {
    if (remote) {
        const { remote: remoteName, branch } = await splitRemoteBranch(root, name);
        if (!(await confirm(`Delete the branch ${branch} on ${remoteName}?`, 'The branch is removed from the remote repository.', 'Delete'))) return;
        await runGitCommand(root, 'Deleting remote branch', ['push', remoteName, '--delete', branch]);
        return;
    }
    if (!(await confirm(`Delete branch ${name}?`, undefined, 'Delete'))) return;
    const result = await gitRaw(root, ['branch', '-d', name]);
    if (result.code === 0) {
        findRepository(root)?.refresh();
        return;
    }
    if (!/not fully merged/.test(result.stderr)) {
        reportGitError(basename(root), `Deleting branch ${name}`, new GitError(['branch', '-d', name], result.code, result.stderr));
        return;
    }
    if (await confirm(`Branch ${name} is not fully merged. Delete it anyway?`, 'Its unmerged commits are only reachable through the reflog afterwards.', 'Force Delete')) {
        await runGitCommand(root, 'Deleting branch', ['branch', '-D', name]);
    }
}

export async function pushBranch(root: string, name: string): Promise<void> {
    const remote = await defaultRemote(root, name);
    if (!remote) {
        notify.warn(`'${basename(root)}' has no remotes to push ${name} to.`);
        return;
    }
    await runGitCommand(root, `Pushing ${name}`, ['push', '-u', remote, name]);
}

export async function deleteTag(root: string, name: string): Promise<void> {
    if (!(await confirm(`Delete tag ${name}?`, undefined, 'Delete'))) return;
    await runGitCommand(root, 'Deleting tag', ['tag', '-d', name]);
}

export async function pushTag(root: string, name: string): Promise<void> {
    const remote = await defaultRemote(root);
    if (remote) await runGitCommand(root, `Pushing ${name}`, ['push', remote, `refs/tags/${name}`]);
    else notify.warn(`'${basename(root)}' has no remotes to push the tag ${name} to.`);
}

export function stashApply(root: string, ref: string, pop = false): Promise<boolean> {
    return runGitCommand(root, pop ? 'Popping stash' : 'Applying stash', ['stash', pop ? 'pop' : 'apply', ref]);
}

export async function stashDrop(root: string, ref: string): Promise<void> {
    if (await confirm(`Drop ${ref}?`, 'The stashed changes are lost.', 'Drop')) await runGitCommand(root, 'Dropping stash', ['stash', 'drop', ref]);
}

/** Opens the diff of one file of a commit against its first parent. `labels` name both sides in the tab title, short hashes by default. */
export function openCommitFileDiff(root: string, hash: string, parent: string | undefined, file: ChangedFile, labels?: [string, string]): Promise<void> {
    const name = basename(file.path);
    const original: DiffSide = file.status === 'A' || !parent ? { type: 'empty', name } : { type: 'git', repo: root, rev: parent, path: file.origPath ?? file.path };
    const modified: DiffSide = file.status === 'D' ? { type: 'empty', name } : { type: 'git', repo: root, rev: hash, path: file.path };
    const [before, after] = labels ?? [parent ? shortHash(parent) : 'empty', shortHash(hash)];
    const title = `${name} (${before} vs ${after})`;
    return openEditor(diffInput(title, original, modified, { repo: root, path: join(root, ...file.path.split('/')) }), { preview: true });
}

/** Files changed between a revision and the working tree, picked and opened as a diff. */
export async function compareWithWorkingTree(root: string, rev: string, label = shortHash(rev)): Promise<void> {
    const [nameStatus, numstat] = await Promise.all([git(root, ['diff', '--name-status', '-z', '-M', rev]), git(root, ['diff', '--numstat', '-z', '-M', rev])]);
    const files = mergeDiffStats(nameStatus, numstat);
    if (files.length === 0) {
        notify.info(`The working tree matches ${label}.`);
        return;
    }
    const picked = await showQuickPick({
        title: `Compare ${label} with Working Tree`,
        placeholder: `${files.length} changed files`,
        matchOnDescription: true,
        items: files.map((file) => ({ label: basename(file.path), description: `${file.status}  ${file.path}`, fileIcon: basename(file.path), file })),
    });
    if (!picked) return;
    const { file } = picked;
    const name = basename(file.path);
    const original: DiffSide = file.status === 'A' ? { type: 'empty', name } : { type: 'git', repo: root, rev, path: file.origPath ?? file.path };
    const modified: DiffSide = file.status === 'D' ? { type: 'empty', name } : { type: 'file', path: join(root, ...file.path.split('/')) };
    await openEditor(diffInput(`${name} (${label} vs Working Tree)`, original, modified, { repo: root, path: join(root, ...file.path.split('/')) }));
}

export function showCommitMenu(event: MouseEvent, root: string, commit: Commit): void {
    if (commit.hash === UNCOMMITTED) {
        showContextMenu(event, [{ label: 'Open Source Control', run: () => executeCommand('workbench.view.scm') }]);
        return;
    }
    const hash = commit.hash;
    const items: MenuItem[] = [
        { label: 'Checkout (Detached)', run: () => checkoutCommit(root, hash) },
        { label: 'Create Branch Here...', run: () => createBranch(root, hash) },
        { label: 'Create Tag Here...', run: () => createTag(root, hash) },
        { separator: true },
        { label: 'Cherry Pick', run: () => cherryPick(root, commit) },
        { label: 'Revert', run: () => revertCommit(root, commit) },
        {
            label: 'Reset Current Branch to Here',
            submenu: [
                { label: 'Soft (keep index and working tree)', run: () => resetTo(root, hash, 'soft') },
                { label: 'Mixed (keep working tree)', run: () => resetTo(root, hash, 'mixed') },
                { label: 'Hard (discard all changes)', run: () => resetTo(root, hash, 'hard') },
            ],
        },
        { separator: true },
        { label: 'Merge into Current Branch...', run: () => mergeIntoCurrent(root, hash, shortHash(hash)) },
        { label: 'Rebase Current Branch onto This...', run: () => rebaseOnto(root, hash, shortHash(hash)) },
        { separator: true },
        { label: 'Compare with Working Tree', run: () => compareWithWorkingTree(root, hash) },
        { separator: true },
        { label: 'Copy Commit Hash', run: () => copyToClipboard(hash) },
        { label: 'Copy Subject', run: () => copyToClipboard(commit.subject) },
    ];
    showContextMenu(event, items);
}

function branchMenuItems(root: string, ref: RefName, branch: BranchRef | undefined): MenuItem[] {
    const remote = ref.kind === 'remote';
    const contributed = branch ? branchMenuContributions().filter((item) => item.when?.(branch) ?? true).map((item): MenuItem => ({ label: item.label, run: () => item.run(branch) })) : [];
    return [
        { label: 'Checkout', disabled: ref.current, run: () => checkoutBranch(root, ref.name, remote) },
        { label: 'Show in Commit Graph', run: () => executeCommand('git.showCommit', root, remote ? `refs/remotes/${ref.name}` : `refs/heads/${ref.name}`) },
        { separator: true },
        { label: 'Merge into Current Branch...', disabled: ref.current, run: () => mergeIntoCurrent(root, ref.name) },
        { label: 'Rebase Current Branch onto This...', disabled: ref.current, run: () => rebaseOnto(root, ref.name) },
        { separator: true },
        { label: 'Rename...', disabled: remote, run: () => renameBranch(root, ref.name) },
        { label: 'Delete...', disabled: ref.current, run: () => deleteBranch(root, ref.name, remote) },
        { separator: true },
        { label: 'Push', disabled: remote, run: () => pushBranch(root, ref.name) },
        { label: 'Compare with Working Tree', run: () => compareWithWorkingTree(root, ref.name, ref.name) },
        ...(contributed.length ? [{ separator: true }] : []),
        ...contributed,
        { separator: true },
        { label: 'Copy Branch Name', run: () => copyToClipboard(ref.name) },
    ];
}

/**
 * Context menu of a ref badge in the graph or a ref row in the Git view. `branch` carries what a
 * Git view row knows about the branch, like its upstream, for the menu entries of extensions.
 */
export function showRefMenu(event: MouseEvent, root: string, ref: RefName, branch?: BranchRef): void {
    if (ref.kind === 'branch' || ref.kind === 'remote') return showContextMenu(event, branchMenuItems(root, ref, branch ?? refOfBadge(root, ref)));
    if (ref.kind === 'tag') {
        return showContextMenu(event, [
            { label: 'Checkout (Detached)', run: () => checkoutCommit(root, `refs/tags/${ref.name}`) },
            { label: 'Merge into Current Branch...', run: () => mergeIntoCurrent(root, ref.name) },
            { label: 'Compare with Working Tree', run: () => compareWithWorkingTree(root, ref.name, ref.name) },
            { separator: true },
            { label: 'Push Tag', run: () => pushTag(root, ref.name) },
            { label: 'Delete Tag...', run: () => deleteTag(root, ref.name) },
            { separator: true },
            { label: 'Copy Tag Name', run: () => copyToClipboard(ref.name) },
        ]);
    }
    if (ref.kind === 'stash') {
        return showContextMenu(event, [
            { label: 'Apply Stash', run: () => stashApply(root, ref.name) },
            { label: 'Pop Stash', run: () => stashApply(root, ref.name, true) },
            { label: 'Drop Stash...', run: () => stashDrop(root, ref.name) },
        ]);
    }
    showContextMenu(event, [{ label: 'Create Branch Here...', run: () => createBranch(root, 'HEAD') }]);
}
