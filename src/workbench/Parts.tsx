import { createSignal, For, onCleanup, Show } from 'solid-js';
import { executeCommand } from '../lib/commands';
import { pendingChord } from '../lib/keybindings';
import { isMac } from '../lib/platform';
import { desktop, isDesktop } from '../lib/rpc';
import { workspace } from '../workspace';
import { layout, panelPosition, sidebarOnRight, toggleAuxiliaryBar, togglePanel, toggleSidebar } from './layout';
import { dismiss, type Notification, runningProgress, toasts } from './notifications';
import { type StatusItem, statusItems, statusMessage } from './statusbar';
import { Codicon, IconLabel, Toolbar, type ToolbarAction } from './ui';
import { appMenuItems, appMenuTitles } from './appmenu';
import { showMenuAt } from './contextmenu';

function MenuBar() {
    return (
        <div class="menubar">
            <img class="menubar-logo" src="/logo.svg" alt="" />
            <For each={appMenuTitles()}>
                {(title) => (
                    <button
                        type="button"
                        class="menubar-item"
                        onMouseDown={(e) => {
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            showMenuAt(rect.left, rect.bottom, appMenuItems(title));
                        }}
                    >
                        {title}
                    </button>
                )}
            </For>
        </div>
    );
}

function WindowControls() {
    const { Events, Window: win } = desktop();
    const [maximized, setMaximized] = createSignal(false);
    const sync = () => void win.IsMaximised().then(setMaximized);
    sync();
    onCleanup(Events.On(Events.Types.Common.WindowDidResize, sync));
    return (
        <div class="window-controls">
            <button type="button" title="Minimize" onClick={() => void win.Minimise()}>
                <Codicon name="chrome-minimize" />
            </button>
            <button type="button" title={maximized() ? 'Restore' : 'Maximize'} onClick={() => void win.ToggleMaximise()}>
                <Codicon name={maximized() ? 'chrome-restore' : 'chrome-maximize'} />
            </button>
            <button type="button" class="close" title="Close" onClick={() => void win.Close()}>
                <Codicon name="chrome-close" />
            </button>
        </div>
    );
}

function layoutControls(): ToolbarAction[] {
    const primary = sidebarOnRight() ? 'right' : 'left';
    const secondary = primary === 'right' ? 'left' : 'right';
    const panelIcon = { bottom: 'layout-panel', top: 'layout-panel', left: 'layout-panel-left', right: 'layout-panel-right' }[panelPosition()];
    return [
        { icon: `layout-sidebar-${primary}${layout().sidebarVisible ? '' : '-off'}`, title: 'Toggle Primary Side Bar', run: toggleSidebar },
        { icon: layout().panelVisible ? panelIcon : 'layout-panel-off', title: 'Toggle Panel', run: togglePanel },
        { icon: `layout-sidebar-${secondary}${layout().auxiliaryBarVisible ? '' : '-off'}`, title: 'Toggle Secondary Side Bar', run: toggleAuxiliaryBar },
    ];
}

export function TitleBar() {
    const title = () => workspace()?.name ?? 'Tiny VSC';
    const customChrome = isDesktop && !isMac;
    return (
        <div
            class="titlebar"
            classList={{ mac: isMac && isDesktop, custom: customChrome }}
            onDblClick={(e) => {
                if (customChrome && (e.target as Element).matches('.titlebar-drag')) void desktop().Window.ToggleMaximise();
            }}
        >
            <Show when={!isMac}>
                <MenuBar />
            </Show>
            <div class="titlebar-drag titlebar-left" />
            <button type="button" class="command-center" onClick={() => executeCommand('workbench.action.quickOpen')}>
                <Codicon name="search" />
                <span>{title()}</span>
            </button>
            <div class="titlebar-drag titlebar-right">
                <Toolbar class="layout-controls" actions={layoutControls()} />
            </div>
            <Show when={customChrome}>
                <WindowControls />
            </Show>
        </div>
    );
}

export function StatusBar() {
    const left = () => statusItems().filter((i) => i.alignment === 'left');
    const right = () => statusItems().filter((i) => i.alignment === 'right');
    const run = (command: string | (() => void) | undefined) => {
        if (typeof command === 'string') void executeCommand(command);
        else command?.();
    };
    const item = (entry: StatusItem) => (
        <Show when={entry.text()}>
            <button type="button" class="status-item" classList={{ clickable: Boolean(entry.command), [entry.kind?.() ?? '']: Boolean(entry.kind?.()) }} title={entry.tooltip?.()} onClick={() => run(entry.command)}>
                <IconLabel text={entry.text()} />
            </button>
        </Show>
    );
    return (
        <div class="statusbar" classList={{ 'no-folder': !workspace() }}>
            <div class="statusbar-left">
                <For each={left()}>{item}</For>
                <For each={runningProgress()}>
                    {(progress) => (
                        <span class="status-item" title={progress.message}>
                            <Codicon name="sync" spin /> {progress.title}
                        </span>
                    )}
                </For>
                <Show when={pendingChord() ?? statusMessage()}>
                    {(text) => <span class="status-item status-message">{pendingChord() ? `(${text()}) was pressed. Waiting for second key of chord...` : text()}</span>}
                </Show>
            </div>
            <div class="statusbar-right">
                <For each={right()}>{item}</For>
            </div>
        </div>
    );
}

function Toast(props: { notification: Notification }) {
    const icon = () => ({ info: 'info', warning: 'warning', error: 'error' })[props.notification.severity];
    return (
        <div class={`toast ${props.notification.severity}`} role="alert">
            <div class="toast-main">
                <Codicon name={icon()} class="toast-icon" />
                <div class="toast-message">{props.notification.message}</div>
                <button type="button" class="action-button" title="Clear Notification" onClick={() => dismiss(props.notification.id)}>
                    <Codicon name="close" />
                </button>
            </div>
            <Show when={props.notification.detail}>
                <div class="toast-detail">{props.notification.detail}</div>
            </Show>
            <Show when={props.notification.actions.length > 0 || props.notification.source}>
                <div class="toast-footer">
                    <span class="toast-source">{props.notification.source}</span>
                    <div class="toast-actions">
                        <For each={props.notification.actions}>
                            {(action) => (
                                <button
                                    type="button"
                                    class="button"
                                    classList={{ secondary: !action.primary }}
                                    onClick={() => {
                                        dismiss(props.notification.id);
                                        void action.run();
                                    }}
                                >
                                    {action.label}
                                </button>
                            )}
                        </For>
                    </div>
                </div>
            </Show>
        </div>
    );
}

export function Toasts() {
    return (
        <div class="toasts">
            <For each={toasts()}>{(notification) => <Toast notification={notification} />}</For>
        </div>
    );
}
