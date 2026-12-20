import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useTab, useUi } from '@st/page/context';
import { LIVE_VIEW, VIEW, placeOfPage } from '../protocol.ts';
import type { ConnectionStatus, LiveView, PageTag, SettingsView } from '../protocol.ts';
import { TAGS } from '../settings-index.js';
import { PlaceFields } from './place.tsx';

function statusText(status: ConnectionStatus, t: (text: string) => string): string {
    switch (status.state) {
        case 'checking':
            return t('Checking the connection…');
        case 'ok':
            return status.model === null ? t('Connected') : `${t('Connected')}: ${status.model}`;
        case 'failed':
            return `${t('Not connected')}: ${status.error}`;
        case 'skipped':
            return t('Status check skipped');
    }
}

// The connection status, on the page of the tag the status check names.
function PageStatus(props: { tag: PageTag }) {
    const { client, t } = useUi();
    const live = client.view<LiveView>(LIVE_VIEW);
    const status = () => {
        const shown = live()?.status;
        return shown?.tag === props.tag ? shown.status : undefined;
    };
    return (
        <Show when={status()}>
            {(shown) => {
                const ok = () => {
                    const current = shown();
                    return current.state === 'ok' ? current : undefined;
                };
                return (
                    <div class="settings_status" data-state={shown().state} role="status">
                        <div class="settings_status_text">{statusText(shown(), t)}</div>
                        <Show when={ok()?.balance}>
                            {(balance) => <div class="settings_status_balance">{balance()}</div>}
                        </Show>
                        <For each={ok()?.notes ?? []}>
                            {(note) => <small class="settings_status_note">{note}</small>}
                        </For>
                    </div>
                );
            }}
        </Show>
    );
}

// Asks for LIVE_VIEW's options and status again when the page is shown again: its tab is reselected, or the window
// shown or focused. The server debounces the reads.
function RecheckWhenShown() {
    const { client } = useUi();
    const tab = useTab();
    const recheck = () => void client.send('settings.live.recheck', {});
    const onVisibility = () => {
        if (document.visibilityState === 'visible' && tab.active()) recheck();
    };
    const onFocus = () => {
        if (tab.active()) recheck();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    onCleanup(() => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('focus', onFocus);
    });
    createEffect(
        () => tab.active(),
        (active, was) => {
            if (active && was === false) recheck();
        },
    );
    return null;
}

// Buttons for the commands whose `page` names this page's tag and, if it lists backends, the connected one.
function PageCommands(props: { tag: PageTag }) {
    const { client, commands } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const [registered, setRegistered] = createSignal(commands.all());
    onCleanup(commands.watch(() => setRegistered(commands.all())));
    const shown = () => {
        const backend = view()?.api.backend ?? '';
        return registered().filter(
            (command) =>
                command.page?.tag === props.tag &&
                (command.page.backends === undefined || command.page.backends.includes(backend)) &&
                command.when?.() !== false,
        );
    };
    return (
        <Show when={shown().length > 0}>
            <div class="settings_page_commands flex-container">
                <For each={shown()}>
                    {(command) => (
                        <div
                            class="menu_button menu_button_icon"
                            role="button"
                            data-command={command.id}
                            onClick={(event) => command.run(event)}
                        >
                            <Show when={command.icon}>{(icon) => <i class={`fa-solid ${icon()}`} />}</Show>
                            <span>{command.label}</span>
                        </div>
                    )}
                </For>
            </div>
        </Show>
    );
}

// Page tag `tag`'s generated settings page. `levels`: the level slider; `presets`: what picks a preset for the page.
export function SettingsPage(props: { tag: PageTag; levels: JSX.Element; presets?: JSX.Element }) {
    const { t } = useUi();
    return (
        <div class="settings-page" data-page={props.tag}>
            <h3 class="margin0">{t(TAGS[props.tag])}</h3>
            {props.levels}
            {props.presets}
            <RecheckWhenShown />
            <PageStatus tag={props.tag} />
            <PageCommands tag={props.tag} />
            <PlaceFields place={placeOfPage(props.tag)} variant="cc" page />
        </div>
    );
}
