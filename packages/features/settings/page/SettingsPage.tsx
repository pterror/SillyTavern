/** @jsxImportSource @st/kit */
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { Button, For, Note, Page, Section, Show, Stack, Status, whenShown } from '@st/kit';
import type { Child, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { useCommands, useTab } from '@st/page/app';
import { LIVE_VIEW, VIEW, placeOfPage, samplerSelectOf } from '../protocol.ts';
import type { ConnectionStatus, LiveView, PageTag, SettingsView } from '../protocol.ts';
import { SETTINGS, TAGS } from '../settings-index.js';
import type { SectionTag, ShownSetting } from '../settings-index.js';
import { isVisible } from '../shown.ts';
import { useEditors } from './editors.ts';
import { PageLevels } from './PageLevels.tsx';
import { SettingControl } from './SettingControl.tsx';
import { shownSetting } from './setting.ts';
import { missingStoryPlaces } from '../story-places.ts';
import type { StoryPlace } from '../story-places.ts';

function statusText(status: ConnectionStatus): Text {
    switch (status.state) {
        case 'checking':
            return text`Checking the connection…`;
        case 'ok':
            return status.model === null ? text`Connected` : text`Connected: ${status.model}`;
        case 'failed':
            return text`Not connected: ${status.error}`;
        case 'skipped':
            return text`Status check skipped`;
    }
}

const okOf = (status: ConnectionStatus) => (status.state === 'ok' ? status : undefined);

const TONES = { checking: 'busy', ok: 'ok', failed: 'error', skipped: 'info' } as const;

// The connection status, on the page of the tag the status check names.
function PageStatus(props: { tag: PageTag }): View {
    const { client } = useTab();
    const live = client.view<LiveView>(LIVE_VIEW);
    const status = () => {
        const shown = live()?.status;
        return shown?.tag === props.tag ? shown.status : undefined;
    };
    return (
        <Show when={status()}>
            {(shown) => (
                <Stack>
                    <Status tone={TONES[shown().state]} text={statusText(shown())} />
                    <Show when={okOf(shown())}>
                        {(ok) => [
                            <Show when={ok().balance}>{(balance) => <Note text={text`${balance()}`} />}</Show>,
                            <For each={ok().notes}>{(note) => <Note text={text`${note}`} />}</For>,
                        ]}
                    </Show>
                </Stack>
            )}
        </Show>
    );
}

// Buttons for the commands whose `page` names this page's tag and, if it lists backends, the connected one.
function PageCommands(props: { tag: PageTag }): View {
    const commands = useCommands();
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const [registered, setRegistered] = createSignal(commands.all());
    onCleanup(
        commands.watch(() => {
            setRegistered(commands.all());
        }),
    );
    const shown = () => {
        const backend = view()?.api.backend ?? '';
        return registered().filter(
            (command) =>
                command.page?.tag === props.tag &&
                (command.page.backends === undefined || command.page.backends.includes(backend)) &&
                command.when?.() !== false,
        );
    };
    return <For each={shown()}>{(command) => <Button command={command.id} />}</For>;
}

// Asks for LIVE_VIEW's options and status again when the page is shown again: its tab is reselected, or the window
// shown or focused. The server debounces the reads.
function useRecheckWhenShown(): void {
    const tab = useTab();
    const recheck = () => void tab.client.send('settings.live.recheck', {});
    whenShown(() => {
        if (tab.active()) recheck();
    });
    createEffect(
        () => tab.active(),
        (active, was) => {
            if (active && was === false) recheck();
        },
    );
}

const PLACES: Record<StoryPlace, Text> = {
    system_prompt: text`System prompt`,
    world_info_before: text`Lorebook entries before the character`,
    world_info_after: text`Lorebook entries after the character`,
    char_description: text`Description`,
    char_personality: text`Personality`,
    scenario: text`Scenario`,
    persona_description: text`Persona description`,
    extension_prompts_before: text`Notes before the prompt`,
    extension_prompts_after: text`Notes after the prompt`,
};

// What the context template in use leaves out of every prompt.
function LeftOut(): View {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const missing = () => {
        const current = view();
        if (current === undefined || current.api.main === 'openai') return [];
        const valueOf = (name: string) => current.values[name] ?? SETTINGS[name]?.default;
        return missingStoryPlaces(valueOf('context/prompts'), valueOf('context/prompt_order'));
    };
    return (
        <Show when={missing().length > 0}>
            <Status tone="warning" text={text`This context template has no place for these, so they are never sent:`} />
            <For each={missing()}>{(place) => <Note text={PLACES[place]} />}</For>
        </Show>
    );
}

type Group = { section: SectionTag | null; settings: { name: string; data: ShownSetting }[] };

// Settings without a section tag first, then one group per section tag (a setting's second tag), in order of first use.
function groupsOf(settings: readonly { name: string; data: ShownSetting }[]): Group[] {
    const loose: Group = { section: null, settings: [] };
    const sections = new Map<SectionTag, Group>();
    for (const setting of settings) {
        const section = setting.data.tags[1];
        if (section === undefined) loose.settings.push(setting);
        else {
            const group = sections.get(section) ?? { section, settings: [] };
            group.settings.push(setting);
            sections.set(section, group);
        }
    }
    return [loose, ...sections.values()];
}

/**
 * Page tag `tag`'s generated settings page: its commands, connection status, levels, then one section per section tag
 * of the settings the page's place holds. `chat` picks the chat tab the page acts on, `presets` the presets switched on
 * for it; the composition root gives both, as they belong to other features.
 */
export function SettingsPage(props: { tag: PageTag; chat?: Child; presets?: Child }): View {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const editors = useEditors();
    useRecheckWhenShown();
    const settings = () =>
        (view()?.places[placeOfPage(props.tag)] ?? []).flatMap((name) => {
            const data = shownSetting(name);
            if (data === undefined) return [];
            if (data.control.kind === 'editor' && editors(data.control.of) === null) return [];
            return [{ name, data }];
        });
    const shown = (group: Group) => {
        const current = view();
        return (
            current !== undefined &&
            group.settings.some(({ data }) => isVisible(data, current.api, samplerSelectOf(current)))
        );
    };
    const controls = (group: Group) => (
        <Stack>
            <Show when={group.section === 'context-template'}>
                <LeftOut />
            </Show>
            <For each={group.settings}>
                {(setting) => <SettingControl setting={setting.name} data={setting.data} />}
            </For>
        </Stack>
    );
    return (
        <Page
            title={TAGS[props.tag]}
            actions={<PageCommands tag={props.tag} />}
            status={<PageStatus tag={props.tag} />}
        >
            <Stack>
                {props.chat}
                <PageLevels />
                {props.presets}
                <For each={groupsOf(settings())}>
                    {(group) => (
                        <Show when={shown(group)}>
                            <Show when={group.section} fallback={controls(group)}>
                                {(section) => <Section title={TAGS[section()]}>{controls(group)}</Section>}
                            </Show>
                        </Show>
                    )}
                </For>
            </Stack>
        </Page>
    );
}
