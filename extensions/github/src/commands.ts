import { copyToClipboard } from '@/lib/clipboard';
import { type Command, registerCommands } from '@/lib/commands';
import { notify } from '@/workbench/notifications';
import { showQuickPick } from '@/workbench/quickinput';
import { type IssueItem, type PullRequest, paginate, repoPath } from './api';
import { checkoutPullRequest } from './actions';
import { currentPullRequest } from './branch';
import { currentBranchPullRequest, loadMoreBranchPullRequests } from './branchPrs';
import { openExternal } from './markdown';
import { openCreatePullRequestPage, openPullRequestPage, openRunPage } from './pages';
import { ago, PR_STATE_ICON, prState } from './status';
import { deleteMergedPrBranches } from './purge';
import { refreshAll, requireRepo, signIn, signOut } from './state';

async function pickPullRequest(title: string): Promise<{ owner: string; repo: string; number: number } | undefined> {
    const ref = await requireRepo();
    const pulls = paginate<PullRequest>(`${repoPath(ref)}/pulls?state=open&per_page=100`, 300);
    const items = (await pulls).map((pr) => ({
        label: `#${pr.number} ${pr.title}`,
        description: `${pr.user.login}, ${ago(pr.created_at)}`,
        detail: `${pr.head.label} into ${pr.base.ref}`,
        icon: PR_STATE_ICON[prState(pr)],
        number: pr.number,
    }));
    const picked = await showQuickPick({ title, placeholder: items.length ? 'Pick a pull request' : 'No open pull requests', items, matchOnDescription: true });
    return picked ? { owner: ref.owner, repo: ref.repo, number: picked.number } : undefined;
}

async function createPullRequest(): Promise<void> {
    const ref = await requireRepo();
    const existing = currentPullRequest()?.pr;
    if (existing && existing.state === 'open') {
        notify.info(`Branch ${existing.head.ref} already has pull request #${existing.number}.`, {
            actions: [{ label: 'Open Pull Request', primary: true, run: () => openPullRequestPage(ref.owner, ref.repo, existing.number) }],
        });
        return;
    }
    await openCreatePullRequestPage(ref.root);
}

async function openPullRequest(owner?: string, repo?: string, number?: number): Promise<void> {
    const target = owner && repo && number ? { owner, repo, number } : await pickPullRequest('Open Pull Request');
    if (target) await openPullRequestPage(target.owner, target.repo, target.number);
}

async function viewIssue(url?: string): Promise<void> {
    if (url) {
        openExternal(url);
        return;
    }
    const ref = await requireRepo();
    const issues = (await paginate<IssueItem>(`${repoPath(ref)}/issues?state=open&per_page=100`, 300)).filter((i) => !i.pull_request);
    const picked = await showQuickPick({
        title: 'View Issue',
        placeholder: issues.length ? 'Pick an issue to open on GitHub' : 'No open issues',
        items: issues.map((i) => ({ label: `#${i.number} ${i.title}`, description: `${i.user.login}, ${ago(i.updated_at)}`, icon: 'issues', url: i.html_url })),
        matchOnDescription: true,
    });
    if (picked) openExternal(picked.url);
}

async function copyPullRequestLink(url?: string): Promise<void> {
    const link = url ?? currentPullRequest()?.pr.html_url ?? currentBranchPullRequest()?.pr?.url;
    if (!link) {
        notify.warn('The current branch has no pull request.');
        return;
    }
    await copyToClipboard(link);
    notify.info('Copied pull request link.');
}

async function signInCommand(): Promise<void> {
    const state = await signIn(true);
    if (state.authenticated) notify.info(`Signed in to GitHub as ${state.login ?? 'unknown'}.`);
    else notify.warn('Not signed in to GitHub. Run `gh auth login` in a terminal or set github.token, then retry.');
}

async function openOnGitHub(suffix: string): Promise<void> {
    const ref = await requireRepo();
    openExternal(`https://github.com/${ref.owner}/${ref.repo}${suffix}`);
}

async function openCurrentPullRequest(): Promise<void> {
    const ref = await requireRepo();
    const pr = currentPullRequest()?.pr ?? currentBranchPullRequest()?.pr;
    if (pr) await openPullRequestPage(ref.owner, ref.repo, pr.number);
    else notify.info('The current branch has no pull request.', { actions: [{ label: 'Create Pull Request', primary: true, run: createPullRequest }] });
}

async function checkout(owner?: string, repo?: string, number?: number): Promise<void> {
    const target = owner && repo && number ? { owner, repo, number } : await pickPullRequest('Checkout Pull Request');
    if (target) await checkoutPullRequest(target);
}

export function registerGitHubCommands(): void {
    const c = (id: string, title: string, run: Command['run'], extra: Partial<Command> = {}): Command => ({ id, title, category: 'GitHub', run, ...extra });
    registerCommands([
        c('github.createPullRequest', 'Create Pull Request', createPullRequest, { icon: 'git-pull-request-create' }),
        c('github.openPullRequest', 'Open Pull Request...', openPullRequest),
        c('github.openCurrentPullRequest', 'Open Pull Request for Current Branch', openCurrentPullRequest),
        c('github.checkoutPullRequest', 'Checkout Pull Request...', checkout),
        c('github.refresh', 'Refresh', refreshAll),
        c('github.signIn', 'Sign In', signInCommand),
        c('github.signOut', 'Sign Out', signOut),
        c('github.openRepository', 'Open Repository on GitHub', () => openOnGitHub('')),
        c('github.openActions', 'Open Actions on GitHub', () => openOnGitHub('/actions')),
        c('github.viewIssue', 'View Issue...', viewIssue),
        c('github.copyPullRequestLink', 'Copy Pull Request Link', copyPullRequestLink),
        c('github.openRun', 'Open Workflow Run', (owner: string, repo: string, id: number) => openRunPage(owner, repo, id), { palette: false }),
        c('github.deleteMergedPrBranches', 'Delete Branches of Merged Pull Requests...', deleteMergedPrBranches, { icon: 'git-pull-request-done' }),
        c('github.loadMorePullRequestBadges', 'Load More Pull Request Badges', loadMoreBranchPullRequests, { icon: 'cloud-download' }),
    ]);
}
