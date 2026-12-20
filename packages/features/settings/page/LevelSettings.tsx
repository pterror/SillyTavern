/** @jsxImportSource @st/kit */
import { For, Note, Picker, Show, Stack } from '@st/kit';
import type { PickerOption, View } from '@st/kit';
import { createMemo } from 'solid-js';
import { text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { TAGS, VIEW, samplerSelectOf } from '../protocol.ts';
import type { Level, PageTag, SettingsView } from '../protocol.ts';
import { SETTINGS } from '../settings-index.js';
import { isVisible } from '../shown.ts';
import { useEditors } from './editors.ts';
import { SettingControl } from './SettingControl.tsx';
import { sent, shownSetting } from './setting.ts';

/**
 * The settings level `level` states, each a SettingControl changing it there, in declaration order, and a Picker adding
 * another of the tab's connection, at the value the tab's range resolves it to. `values`: setting name -> the value `level` states (a
 * preset's `settings`). Statements of no one setting (switches, rules) aren't shown.
 */
export function LevelSettings(props: { level: Level; values: Readonly<Record<string, unknown>> }): View {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const editors = useEditors();
    // Shown settings in declaration order, but for an editor the root has none for.
    const shown = createMemo(() =>
        Object.keys(SETTINGS).flatMap((name) => {
            const data = shownSetting(name);
            if (data === undefined) return [];
            if (data.control.kind === 'editor' && editors(data.control.of) === null) return [];
            return [{ name, data }];
        }),
    );
    const stated = () => shown().filter(({ name }) => name in props.values);
    // Those for the tab's connection, as its settings pages show them (labels repeat across backends), grouped by
    // page in order of first declaration.
    const addable = createMemo((): PickerOption[] => {
        const current = view();
        if (current === undefined) return [];
        const byPage = new Map<PageTag, PickerOption[]>();
        for (const { name, data } of shown()) {
            if (name in props.values || !isVisible(data, current.api, samplerSelectOf(current))) continue;
            const page = data.tags[0];
            const options = byPage.get(page) ?? [];
            options.push({ id: name, label: data.label, group: TAGS[page] });
            byPage.set(page, options);
        }
        return [...byPage.values()].flat();
    });
    const add = (name: string) =>
        sent(
            client.send('settings.set', {
                setting: name,
                level: props.level,
                value: view()?.values[name] ?? SETTINGS[name]?.default ?? null,
            }),
        );
    return (
        <Stack>
            <Show when={stated().length > 0} fallback={<Note text={text`It sets nothing yet.`} />}>
                <For each={stated()}>
                    {(setting) => (
                        <SettingControl
                            setting={setting.name}
                            data={setting.data}
                            at={{ level: props.level, value: props.values[setting.name] }}
                        />
                    )}
                </For>
            </Show>
            <Picker
                label={text`Add a setting`}
                placeholder={text`Search settings…`}
                options={addable()}
                value={null}
                onChange={add}
            />
        </Stack>
    );
}
