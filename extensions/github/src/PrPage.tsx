import { createSignal, For, Match, onCleanup, Show, Switch } from 'solid-js';
import type { PageProps } from '@/editor/pages';
import { copyToClipboard } from '@/lib/clipboard';
import { pluralize } from '@/lib/format';
import { Button, Codicon, ProgressBar, Toolbar } from '@/workbench/ui';
import type { PullRequest } from './api';
import { checkoutPullRequest, localRepo } from './actions';
import { prefetchPullRequest } from './diff';
import { openExternal } from './markdown';
import { Conversation } from './PrConversation';
import { Checks, Files, Sidebar } from './PrParts';
import { createPullRequestData, type PullRequestData, readTarget } from './prData';
import { Avatar, StatusGlyph } from './rows';
import { ago, PR_STATE_ICON, PR_STATE_LABEL, prState } from './status';
import { pageVisible } from './visibility';

type Tab = 'conversation' | 'files' | 'checks';

function Header(props: { data: PullRequestData; pr: PullRequest }) {
    const state = () => prState(props.pr);
    const canCheckout = () => localRepo(props.data.target) !== undefined;
    return (
        <div class="gh-page-header">
            <h1 class="gh-title selectable">
                {props.pr.title} <span class="gh-number">#{props.pr.number}</span>
            </h1>
            <div class="gh-subtitle">
                <span class={`gh-state-badge gh-state-bg-${state()}`}>
                    <Codicon name={PR_STATE_ICON[state()]} /> {PR_STATE_LABEL[state()]}
                </span>
                <Avatar url={props.pr.user.avatar_url} />
                <span>
                    <strong>{props.pr.user.login}</strong> {prState(props.pr) === 'merged' ? 'merged' : 'wants to merge'} {pluralize(props.pr.commits ?? 0, 'commit')} into <code class="gh-branch">{props.pr.base.ref}</code> from{' '}
                    <code class="gh-branch">{props.pr.head.label}</code>
                </span>
                <span class="muted">opened {ago(props.pr.created_at)}</span>
            </div>
            <div class="gh-header-actions">
                <Button secondary icon="git-branch" disabled={!canCheckout()} title={canCheckout() ? 'Check out the head branch locally' : 'Open a clone of this repository to check out'} onClick={() => void checkoutPullRequest(props.data.target, props.pr)}>
                    Checkout
                </Button>
                <Button secondary icon="link-external" onClick={() => openExternal(props.pr.html_url)}>
                    Open on GitHub
                </Button>
                <Toolbar
                    actions={[
                        { icon: 'copy', title: 'Copy Pull Request Link', run: () => void copyToClipboard(props.pr.html_url) },
                        { icon: 'refresh', title: 'Refresh', run: () => props.data.reload() },
                    ]}
                />
            </div>
        </div>
    );
}

function Tabs(props: { tab: Tab; onTab: (tab: Tab) => void; data: PullRequestData; pr: PullRequest }) {
    const commentCount = () => (props.data.comments.data()?.length ?? 0) + (props.data.reviewComments.data()?.length ?? 0);
    const tabs = (): { id: Tab; label: string; icon: string; count?: number }[] => [
        { id: 'conversation', label: 'Conversation', icon: 'comment-discussion', count: commentCount() },
        { id: 'files', label: 'Files Changed', icon: 'diff', count: props.pr.changed_files ?? props.data.files.data()?.length },
        { id: 'checks', label: 'Checks', icon: 'checklist', count: props.data.checks.data()?.items.length },
    ];
    return (
        <div class="gh-tabs" role="tablist">
            <For each={tabs()}>
                {(tab) => (
                    <button type="button" role="tab" class="gh-tab" classList={{ active: props.tab === tab.id }} aria-selected={props.tab === tab.id} onClick={() => props.onTab(tab.id)}>
                        <Codicon name={tab.icon} /> {tab.label}
                        <Show when={tab.count !== undefined}>
                            <span class="badge">{tab.count}</span>
                        </Show>
                        <Show when={tab.id === 'checks' && props.data.checks.data()?.overall}>{(overall) => <StatusGlyph status={overall()} />}</Show>
                    </button>
                )}
            </For>
            <span class="gh-tabs-stat">
                <Show when={props.pr.additions !== undefined}>
                    <span class="gh-additions">+{props.pr.additions}</span> <span class="gh-deletions">-{props.pr.deletions}</span>
                </Show>
            </span>
        </div>
    );
}

function Loaded(props: { data: PullRequestData; pr: PullRequest }) {
    const [tab, setTab] = createSignal<Tab>('conversation');
    const repoUrl = () => `https://github.com/${props.data.target.owner}/${props.data.target.repo}`;
    return (
        <>
            <Header data={props.data} pr={props.pr} />
            <Tabs tab={tab()} onTab={setTab} data={props.data} pr={props.pr} />
            <div class="gh-page-content">
                <div class="gh-main">
                    <Switch>
                        <Match when={tab() === 'conversation'}>
                            <Conversation data={props.data} pr={props.pr} repoUrl={repoUrl()} />
                        </Match>
                        <Match when={tab() === 'files'}>
                            <Files data={props.data} pr={props.pr} />
                        </Match>
                        <Match when={tab() === 'checks'}>
                            <Checks data={props.data} />
                        </Match>
                    </Switch>
                </div>
                <Sidebar data={props.data} pr={props.pr} />
            </div>
        </>
    );
}

export function PullRequestPage(props: PageProps) {
    const data = createPullRequestData(readTarget(props.props), () => pageVisible(props));
    const busy = () => data.pr.loading() || data.files.loading() || data.checks.loading() || data.comments.loading();
    const timer = setInterval(() => pageVisible(props) && data.pr.data()?.state === 'open' && data.checks.data()?.pending && data.reload(), 30_000);
    onCleanup(() => clearInterval(timer));
    let prefetched = false;
    const prefetch = (pr: PullRequest) => {
        if (prefetched || !pageVisible(props)) return;
        prefetched = true;
        // A failed prefetch only means diffs fall back to the contents API when opened.
        prefetchPullRequest(data.target, pr).catch(() => undefined);
    };
    return (
        <div class="gh-page">
            <ProgressBar active={busy()} />
            <Switch>
                <Match when={data.pr.error()}>{(error) => <p class="gh-error-text gh-page-message">{error()}</p>}</Match>
                <Match when={data.pr.data()}>
                    {(pr) => {
                        prefetch(pr());
                        return <Loaded data={data} pr={pr()} />;
                    }}
                </Match>
                <Match when={true}>
                    <p class="muted gh-page-message">Loading pull request...</p>
                </Match>
            </Switch>
        </div>
    );
}
