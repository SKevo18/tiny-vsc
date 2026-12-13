import { type JSX, Show } from 'solid-js';
import { copyToClipboard } from '@/lib/clipboard';
import { executeCommand } from '@/lib/commands';
import { showContextMenu } from '@/workbench/contextmenu';
import { Codicon } from '@/workbench/ui';
import type { IssueItem, PullRequest, RepoRef, WorkflowRun } from './api';
import { openExternal } from './markdown';
import { ago, PR_STATE_ICON, PR_STATE_LABEL, prState, runStatusIcon, type StatusIcon } from './status';

export function StatusGlyph(props: { status: StatusIcon; class?: string }) {
    const name = () => props.status.icon.replace('~spin', '');
    return <Codicon name={name()} spin={props.status.icon.endsWith('~spin')} class={`gh-tone-${props.status.tone}${props.class ? ` ${props.class}` : ''}`} title={props.status.label} />;
}

export function Avatar(props: { url: string | undefined; size?: number; title?: string }) {
    return (
        <Show when={props.url} fallback={<Codicon name="account" class="gh-avatar-fallback" />}>
            {(url) => <img class="gh-avatar" src={url()} width={props.size ?? 16} height={props.size ?? 16} alt="" title={props.title} draggable={false} />}
        </Show>
    );
}

/** A 22px row of a side bar list with an indent, icon, label and dimmed description. */
export function Row(props: {
    depth: number;
    icon?: JSX.Element;
    label: JSX.Element;
    description?: string;
    title?: string;
    twistie?: 'open' | 'closed';
    onClick?: () => void;
    onContextMenu?: (event: MouseEvent) => void;
    children?: JSX.Element;
}) {
    return (
        <div class="list-row gh-row" style={{ 'padding-left': `${props.depth * 8 + 4}px` }} title={props.title} onClick={() => props.onClick?.()} onContextMenu={(e) => props.onContextMenu?.(e)}>
            <span class="twistie">
                <Show when={props.twistie}>{(t) => <Codicon name={t() === 'open' ? 'chevron-down' : 'chevron-right'} />}</Show>
            </span>
            {props.icon}
            <span class="gh-row-label">{props.label}</span>
            <Show when={props.description}>
                <span class="gh-row-description">{props.description}</span>
            </Show>
            {props.children}
        </div>
    );
}

export function MessageRow(props: { depth: number; text: string; error?: boolean }) {
    return (
        <div class="gh-message" classList={{ 'gh-message-error': props.error ?? false }} style={{ 'padding-left': `${props.depth * 8 + 24}px` }} title={props.text}>
            {props.text}
        </div>
    );
}

export function LoadMoreRow(props: { depth: number; loading: boolean; onClick: () => void }) {
    return <Row depth={props.depth} icon={<Codicon name={props.loading ? 'loading' : 'more'} spin={props.loading} />} label="Load more..." onClick={() => props.onClick()} />;
}

export type PullItem = Pick<PullRequest, 'number' | 'title' | 'html_url' | 'user' | 'created_at' | 'draft'> & { state: string; merged_at?: string | null; pull_request?: { merged_at?: string | null } };

function pullMenu(event: MouseEvent, ref: RepoRef, pr: PullItem) {
    showContextMenu(event, [
        { label: 'Open Pull Request', run: () => executeCommand('github.openPullRequest', ref.owner, ref.repo, pr.number) },
        { label: 'Open on GitHub', run: () => openExternal(pr.html_url) },
        { label: 'Copy Pull Request Link', run: () => copyToClipboard(pr.html_url) },
        { separator: true },
        { label: 'Checkout Pull Request', run: () => executeCommand('github.checkoutPullRequest', ref.owner, ref.repo, pr.number) },
    ]);
}

export function PullRow(props: { repo: RepoRef; pr: PullItem; depth: number }) {
    const state = () => prState(props.pr);
    return (
        <Row
            depth={props.depth}
            icon={<Codicon name={PR_STATE_ICON[state()]} class={`gh-state-${state()}`} />}
            label={
                <>
                    <span class="gh-number">#{props.pr.number}</span> {props.pr.title}
                </>
            }
            description={props.pr.user.login}
            title={`#${props.pr.number} ${props.pr.title}\n${PR_STATE_LABEL[state()]}, opened ${ago(props.pr.created_at)} by ${props.pr.user.login}`}
            onClick={() => executeCommand('github.openPullRequest', props.repo.owner, props.repo.repo, props.pr.number)}
            onContextMenu={(e) => pullMenu(e, props.repo, props.pr)}
        />
    );
}

export function IssueRow(props: { issue: IssueItem; depth: number }) {
    return (
        <Row
            depth={props.depth}
            icon={<Codicon name="issues" class="gh-state-open" />}
            label={
                <>
                    <span class="gh-number">#{props.issue.number}</span> {props.issue.title}
                </>
            }
            description={ago(props.issue.updated_at)}
            title={`#${props.issue.number} ${props.issue.title}\nOpened ${ago(props.issue.created_at)} by ${props.issue.user.login}`}
            onClick={() => executeCommand('github.viewIssue', props.issue.html_url)}
            onContextMenu={(e) =>
                showContextMenu(e, [
                    { label: 'Open Issue on GitHub', run: () => openExternal(props.issue.html_url) },
                    { label: 'Copy Issue Link', run: () => copyToClipboard(props.issue.html_url) },
                ])
            }
        />
    );
}

export function RunRow(props: { repo: RepoRef; run: WorkflowRun; depth: number }) {
    const status = () => runStatusIcon(props.run.status, props.run.conclusion);
    const description = () => [props.run.head_branch, props.run.event, ago(props.run.created_at)].filter(Boolean).join(' \u00b7 ');
    return (
        <Row
            depth={props.depth}
            icon={<StatusGlyph status={status()} />}
            label={props.run.display_title}
            description={description()}
            title={`${props.run.name ?? 'Workflow'} #${props.run.run_number}: ${props.run.display_title}\n${status().label}, ${props.run.event} on ${props.run.head_branch ?? ''}, ${ago(props.run.created_at)}`}
            onClick={() => executeCommand('github.openRun', props.repo.owner, props.repo.repo, props.run.id)}
            onContextMenu={(e) =>
                showContextMenu(e, [
                    { label: 'Open Run', run: () => executeCommand('github.openRun', props.repo.owner, props.repo.repo, props.run.id) },
                    { label: 'Open on GitHub', run: () => openExternal(props.run.html_url) },
                    { label: 'Copy Run Link', run: () => copyToClipboard(props.run.html_url) },
                ])
            }
        />
    );
}
