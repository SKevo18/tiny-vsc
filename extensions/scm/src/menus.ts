import type { Repository } from '@ext/git/src/repository';
import { copyToClipboard } from '@/lib/clipboard';
import { executeCommand } from '@/lib/commands';
import { keybindingFor } from '@/lib/keybindings';
import { isMac, isWindows } from '@/lib/platform';
import { call } from '@/lib/rpc';
import { type MenuItem, showContextMenu } from '@/workbench/contextmenu';
import { commitRepository } from './commit';
import { commitActions } from './commitActions';
import { commitMessage, type Resource } from './model';
import { addToGitignore, discardResources, openChange, openResourceFile, revealInExplorer, stageResources, unstageResources } from './operations';

function item(label: string, command: string): MenuItem {
    return { label, keybinding: keybindingFor(command), run: () => executeCommand(command) };
}

/** The commit button dropdown, with the variants VS Code offers and the entries other extensions registered. */
export function commitMenuItems(repo: Repository): MenuItem[] {
    const contributed = commitActions().filter((a) => a.when?.(repo.root) ?? true);
    return [
        { label: 'Commit', run: () => commitRepository(repo, 'default') },
        { label: 'Commit Staged', run: () => commitRepository(repo, 'staged') },
        { label: 'Commit All', run: () => commitRepository(repo, 'all') },
        { separator: true },
        { label: 'Commit (Amend)', run: () => commitRepository(repo, 'amend') },
        { separator: true },
        { label: 'Commit and Push', run: () => commitRepository(repo, 'default', 'push') },
        { label: 'Commit and Sync', run: () => commitRepository(repo, 'default', 'sync') },
        ...(contributed.length ? [{ separator: true }] : []),
        ...contributed.map((a): MenuItem => ({ label: a.label, icon: a.icon, run: () => a.run(repo.root, commitMessage(repo)) })),
    ];
}

const REVEAL_LABEL = isMac ? 'Reveal in Finder' : isWindows ? 'Reveal in File Explorer' : 'Open Containing Folder';

/** Context menu of a repository header in the Source Control view. */
export function showRepositoryMenu(event: MouseEvent, repo: Repository): void {
    showContextMenu(event, [
        { label: REVEAL_LABEL, run: () => call('fs.reveal', { path: repo.root }) },
        { label: 'Open in Integrated Terminal', run: () => executeCommand('workbench.action.terminal.new', { cwd: repo.root }) },
        { separator: true },
        { label: 'Close Repository', run: () => executeCommand('git.close', repo.root) },
        { separator: true },
        { label: 'Copy Path', run: () => copyToClipboard(repo.root) },
    ]);
}

/** The ... menu in the view title. */
export function moreActionsMenu(): MenuItem[] {
    return [
        item('Pull', 'git.pull'),
        item('Push', 'git.push'),
        item('Clone', 'git.clone'),
        item('Checkout to...', 'git.checkout'),
        item('Fetch', 'git.fetch'),
        { separator: true },
        { label: 'Commit', submenu: [item('Commit', 'git.commit'), item('Commit Staged', 'git.commitStaged'), item('Commit All', 'git.commitAll'), item('Commit (Amend)', 'git.commitAmend'), item('Undo Last Commit', 'git.undoCommit')] },
        { label: 'Changes', submenu: [item('Stage All Changes', 'git.stageAll'), item('Unstage All Changes', 'git.unstageAll'), item('Discard All Changes', 'git.discardAll')] },
        { label: 'Pull, Push', submenu: [item('Sync', 'git.sync'), item('Pull', 'git.pull'), item('Pull (Rebase)', 'git.pullRebase'), item('Push', 'git.push'), item('Push (Force)', 'git.pushForce'), item('Fetch', 'git.fetch')] },
        {
            label: 'Branch',
            submenu: [item('Merge...', 'git.merge'), item('Rebase Branch...', 'git.rebase'), { separator: true }, item('Create Branch...', 'git.branch'), item('Create Branch From...', 'git.branchFrom'), { separator: true }, item('Rename Branch...', 'git.renameBranch'), item('Delete Branch...', 'git.deleteBranch'), { separator: true }, item('Publish Branch...', 'git.publish'), item('Cherry Pick...', 'git.cherryPick')],
        },
        { label: 'Remote', submenu: [item('Add Remote...', 'git.addRemote'), item('Remove Remote', 'git.removeRemote')] },
        {
            label: 'Stash',
            submenu: [item('Stash', 'git.stash'), item('Stash (Include Untracked)', 'git.stashIncludeUntracked'), item('Stash Staged', 'git.stashStaged'), { separator: true }, item('Apply Latest Stash', 'git.stashApplyLatest'), item('Apply Stash...', 'git.stashApply'), { separator: true }, item('Pop Latest Stash', 'git.stashPopLatest'), item('Pop Stash...', 'git.stashPop'), { separator: true }, item('Drop Stash...', 'git.stashDrop')],
        },
        { label: 'Tags', submenu: [item('Create Tag', 'git.createTag'), item('Delete Tag', 'git.deleteTag'), item('Push Tags', 'git.pushTags')] },
        { separator: true },
        item('Close Repository', 'git.close'),
        item('Scan for Repositories', 'git.scanRepositories'),
        item('Show Git Output', 'git.showOutput'),
    ];
}

/** Context menu of one or more selected changes of the same repository. */
export function showResourceMenu(event: MouseEvent, resources: Resource[]): void {
    const first = resources[0];
    if (!first) return;
    const stageable = resources.filter((r) => r.group !== 'index');
    const staged = resources.filter((r) => r.group === 'index');
    const discardable = resources.filter((r) => r.group === 'workingTree' || r.group === 'untracked');
    const untracked = resources.filter((r) => r.untracked);
    showContextMenu(event, [
        { label: 'Open Changes', disabled: first.untracked || first.group === 'merge', run: () => Promise.all(resources.map((r) => openChange(r))) },
        { label: 'Open File', disabled: resources.every((r) => r.deleted), run: () => Promise.all(resources.filter((r) => !r.deleted).map((r) => openResourceFile(r))) },
        { separator: true },
        { label: 'Stage Changes', disabled: !stageable.length, run: () => stageResources(stageable) },
        { label: 'Unstage Changes', disabled: !staged.length, run: () => unstageResources(staged) },
        { label: 'Discard Changes', disabled: !discardable.length, run: () => discardResources(discardable) },
        { separator: true },
        { label: 'Add to .gitignore', disabled: !untracked.length, run: () => addToGitignore(first.repo, untracked.map((r) => r.path)) },
        { label: 'Reveal in Explorer View', disabled: first.deleted, run: () => revealInExplorer(first.abs) },
        { label: 'Reveal in Finder', disabled: first.deleted, run: () => executeCommand('revealFileInOS', first.abs) },
        { separator: true },
        { label: 'Copy Path', run: () => executeCommand('copyFilePath', first.abs) },
        { label: 'Copy Relative Path', run: () => executeCommand('copyRelativeFilePath', first.abs) },
        { separator: true },
        { label: 'Open File History', disabled: first.untracked, run: () => executeCommand('git.fileHistory', first.abs) },
    ]);
}
