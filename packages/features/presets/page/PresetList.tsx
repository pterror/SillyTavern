/** @jsxImportSource @st/kit */
import {
    Button,
    Collection,
    Dialog,
    Facts,
    Field,
    For,
    Note,
    Page,
    Picker,
    Row,
    Section,
    Show,
    Split,
    Stack,
    Status,
    Switch,
    TextField,
    chooseFiles,
    download,
} from '@st/kit';
import type { Child, ItemProps, PickerOption, View } from '@st/kit';
import { createMemo, createSignal } from 'solid-js';
import { switchingLevelOf } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import type { RecentKeys } from '../listing.ts';
import { VIEW, importWarnings } from '../protocol.ts';
import type { AnyPreset, BuiltInKind, PresetFile, PresetsView } from '../protocol.ts';
import { upstreamPartsOf } from '../upstream-files.ts';
import type { UpstreamPart } from '../upstream-files.ts';
import { GROUPS, listedByGroup } from './grouping.ts';
import { useLevelName } from './level-name.ts';
import type { LevelsView, PresetLevel } from './level-name.ts';

const KINDS: Record<BuiltInKind, Text> = {
    'Chat Completion': text`Chat Completion`,
    'Text Completion': text`Text Completion`,
    NovelAI: text`NovelAI`,
    KoboldAI: text`KoboldAI`,
    Instruct: text`Instruct`,
    Context: text`Context`,
    'System Prompt': text`System Prompt`,
    Reasoning: text`Reasoning`,
    Theme: text`Theme`,
};

const levelOf = (preset: AnyPreset): PresetLevel => `preset:${preset.key}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isFile = (value: unknown): value is PresetFile =>
    isRecord(value) && typeof value['name'] === 'string' && isRecord(value['settings']);

/** A preset in a chosen file: this app's own (`kind` null), or a part of an upstream one. */
type Found = ({ readonly kind: null } & PresetFile) | UpstreamPart;

// The "Start from" choice meaning an empty preset; no preset key or built-in id is empty.
const NOTHING = '';

/**
 * The Presets page: the presets in a list grouped by what they set, the recently used first, and the chosen one's
 * detail: its name, where it is on, switching it on or off at the top of the tab's range, export, delete, and its
 * settings, which `settings` draws (the settings a level states, changed there). `levels`: the tab's levels.
 * `recent`: the recently switched-on presets.
 */
export function PresetList(props: {
    levels?: Child;
    settings: (level: PresetLevel, values: Readonly<Record<string, unknown>>) => Child;
    recent: RecentKeys;
}): View {
    const { client } = useTab();
    const view = client.view<PresetsView>(VIEW);
    const settings = client.view<LevelsView>('settings');
    const levelName = useLevelName();
    const [recent, setRecent] = createSignal(props.recent.read());
    const [query, setQuery] = createSignal('');
    const [selected, setSelected] = createSignal<string | null>(null);
    const [creating, setCreating] = createSignal(false);
    const [deleting, setDeleting] = createSignal<AnyPreset | null>(null);
    const [overwriting, setOverwriting] = createSignal<readonly Found[] | null>(null);
    // What the last import couldn't take over, or not as it was.
    const [leftOut, setLeftOut] = createSignal<readonly string[]>([]);

    const all = () => view()?.all ?? [];
    const byKey = createMemo(() => new Map(all().map((preset) => [preset.key, preset])));
    const chosen = () => {
        const key = selected();
        return key === null ? undefined : byKey().get(key);
    };
    const top = () => settings()?.range.to ?? 'default';
    const at = (preset: AnyPreset) => switchingLevelOf(levelOf(preset), settings()?.switches ?? {});
    const listed = createMemo(() => listedByGroup(recent(), all(), query().trim()));
    const groupOf = createMemo(() => new Map(listed().map((entry) => [entry.preset.key, entry.group])));
    const itemOf = (key: string): ItemProps => {
        const preset = byKey().get(key);
        if (preset === undefined) return { title: text`` };
        const level = at(preset);
        return {
            title: text`${preset.name}`,
            group: groupOf().get(key),
            badges: level === null ? [] : [levelName(level)],
        };
    };

    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        // TODO(step 4): the page core's client types the server's refusal as a string; it is Data.
        if (!result.ok) throw text`Not done: ${result.error as Data}`;
        return result.outcome;
    };
    const taken = (name: string) => all().some((preset) => preset.name === name);
    const switchAtTop = async (preset: AnyPreset, on: boolean) => {
        await send('settings.switch', { level: levelOf(preset), on });
        if (on) setRecent(props.recent.use(preset.key));
    };
    const importFile = async () => {
        const [file] = await chooseFiles({ accept: '.json' });
        if (file === undefined) return;
        let parsed: unknown;
        try {
            parsed = JSON.parse(await file.text());
        } catch {
            parsed = undefined;
        }
        const found = isFile(parsed) ? [{ kind: null, ...parsed }] : upstreamPartsOf(parsed, file.name);
        if (found.length === 0) throw text`That file holds no preset.`;
        if (found.some(({ name }) => taken(name))) setOverwriting(found);
        else await store(found);
    };
    const store = async (found: readonly Found[]) => {
        setLeftOut([]);
        const stored = new Set<string>();
        for (const each of found) {
            if (each.kind === null) {
                const { name, settings: values } = each;
                // oxlint-disable-next-line no-await-in-loop -- parts of one name go into one preset, in turn
                await send('presets.all.import', { name, settings: values, overwrite: taken(name) });
            } else {
                // oxlint-disable-next-line no-await-in-loop -- as above
                const outcome = await send('presets.upstream.import', { ...each, on: false });
                const warnings = importWarnings(outcome);
                setLeftOut((before) => [...before, ...warnings]);
            }
            stored.add(each.name);
        }
        if (stored.size === 1) setSelected(all().find((preset) => stored.has(preset.name))?.key ?? null);
    };

    const Detail = (detail: { preset: AnyPreset }): View => {
        const where = () => at(detail.preset);
        const whereText = () => {
            const level = where();
            return level === null ? text`Not for this tab` : text`At ${levelName(level)}`;
        };
        return (
            <Section title={text`${detail.preset.name}`}>
                <Stack>
                    <TextField
                        label={text`Name`}
                        value={detail.preset.name}
                        onChange={(to) =>
                            to.trim() === '' || to === detail.preset.name
                                ? undefined
                                : send('presets.all.rename', { name: detail.preset.name, to })
                        }
                    />
                    <Facts
                        facts={[
                            { label: text`Kind`, value: GROUPS[detail.preset.group] },
                            { label: text`Switched on`, value: whereText() },
                        ]}
                    />
                    <Show when={top() !== 'default'}>
                        <Switch
                            label={text`On: ${levelName(top())}`}
                            value={where() === top()}
                            onChange={(on) => switchAtTop(detail.preset, on)}
                        />
                    </Show>
                    <Row>
                        <Button
                            label={text`Export`}
                            icon="save"
                            onPress={() => {
                                const file: PresetFile = { name: detail.preset.name, settings: detail.preset.settings };
                                download(
                                    `${detail.preset.name}.json`,
                                    JSON.stringify(file, null, 4),
                                    'application/json',
                                );
                            }}
                        />
                        <Button
                            label={text`Delete`}
                            icon="delete"
                            tone="danger"
                            onPress={() => {
                                setDeleting(detail.preset);
                            }}
                        />
                    </Row>
                    <Section title={text`What it sets`}>
                        {props.settings(levelOf(detail.preset), detail.preset.settings)}
                    </Section>
                </Stack>
            </Section>
        );
    };

    return (
        <Page
            title={text`Presets`}
            actions={
                <Row>
                    <Button
                        label={text`New preset`}
                        icon="add"
                        onPress={() => {
                            setCreating(true);
                        }}
                    />
                    <Button label={text`Import preset`} onPress={importFile} />
                </Row>
            }
            status={
                <For each={leftOut()}>
                    {(part) => <Status tone="warning" text={text`Imported, but: ${part as Data}`} />}
                </For>
            }
        >
            {props.levels}
            <Split
                list={
                    <Stack>
                        <TextField
                            label={text`Search presets`}
                            kind="search"
                            value={query()}
                            onChange={(typed) => {
                                setQuery(typed);
                            }}
                        />
                        <Collection
                            label={text`Presets`}
                            items={listed().map((entry) => entry.preset.key)}
                            item={itemOf}
                            selected={selected()}
                            onSelect={setSelected}
                        />
                        <Show when={view() !== undefined && listed().length === 0}>
                            <Note text={all().length === 0 ? text`No presets yet.` : text`No preset matches.`} />
                        </Show>
                    </Stack>
                }
                detail={
                    <Show when={chosen()} fallback={<Note text={text`Choose a preset to see what it sets.`} />}>
                        {(preset) => <Detail preset={preset()} />}
                    </Show>
                }
                narrow={chosen() === undefined ? 'list' : 'detail'}
                onBack={() => setSelected(null)}
                backLabel={text`All presets`}
            />
            <Show when={creating()}>
                <CreatePreset
                    view={view()}
                    taken={taken}
                    send={send}
                    done={(name) => {
                        setCreating(false);
                        if (name !== null) setSelected(all().find((preset) => preset.name === name)?.key ?? null);
                    }}
                />
            </Show>
            <Show when={deleting()}>
                {(preset) => (
                    <Dialog
                        title={text`Delete preset`}
                        onClose={() => setDeleting(null)}
                        actions={[
                            <Button
                                label={text`Delete`}
                                icon="delete"
                                tone="danger"
                                onPress={async () => {
                                    await send('presets.all.delete', { name: preset().name });
                                    if (selected() === preset().key) setSelected(null);
                                    setDeleting(null);
                                }}
                            />,
                            <Button
                                label={text`Cancel`}
                                onPress={() => {
                                    setDeleting(null);
                                }}
                            />,
                        ]}
                    >
                        <Note text={text`Delete *${preset().name}*? This can’t be undone.`} />
                    </Dialog>
                )}
            </Show>
            <Show when={overwriting()}>
                {(found) => (
                    <Dialog
                        title={text`Replace preset`}
                        onClose={() => setOverwriting(null)}
                        actions={[
                            <Button
                                label={text`Replace`}
                                tone="danger"
                                onPress={async () => {
                                    await store(found());
                                    setOverwriting(null);
                                }}
                            />,
                            <Button
                                label={text`Cancel`}
                                onPress={() => {
                                    setOverwriting(null);
                                }}
                            />,
                        ]}
                    >
                        <Note text={text`You already have these. Replace what they set with the file’s?`} />
                        <For each={[...new Set(found().map(({ name }) => name))].filter(taken)}>
                            {(name) => <Note text={text`${name as Data}`} />}
                        </For>
                    </Dialog>
                )}
            </Show>
        </Page>
    );
}

/** Names a new preset and what it starts from; `done` with its name once made, or null if cancelled. */
function CreatePreset(props: {
    view: PresetsView | undefined;
    taken: (name: string) => boolean;
    send: (type: string, payload: Record<string, unknown>) => Promise<unknown>;
    done: (name: string | null) => void;
}): View {
    const [name, setName] = createSignal('');
    const [from, setFrom] = createSignal(NOTHING);
    const starts = (): PickerOption[] => [
        { id: NOTHING, label: text`Nothing` },
        ...(props.view?.all ?? []).map((preset) => ({
            id: levelOf(preset),
            label: text`${preset.name}`,
            group: text`Your presets`,
        })),
        ...(props.view?.builtIn ?? []).map((builtIn) => ({
            id: `builtIn:${builtIn.id}`,
            label: text`${builtIn.name} (${KINDS[builtIn.label]})`,
            group: text`Built-in`,
        })),
    ];
    const create = async () => {
        const named = name().trim();
        if (named === '') throw text`Name the preset.`;
        if (props.taken(named)) throw text`A preset with that name already exists.`;
        const start = from();
        await props.send(
            'presets.all.create',
            start === NOTHING
                ? { name: named }
                : start.startsWith('builtIn:')
                  ? { name: named, builtIn: start.slice('builtIn:'.length) }
                  : { name: named, from: start },
        );
        props.done(named);
    };
    return (
        <Dialog
            title={text`New preset`}
            onClose={() => props.done(null)}
            actions={[
                <Button label={text`Create`} icon="add" tone="primary" onPress={create} />,
                <Button label={text`Cancel`} onPress={() => props.done(null)} />,
            ]}
        >
            <TextField
                label={text`Name`}
                value={name()}
                onChange={(typed) => {
                    setName(typed);
                }}
            />
            <Field label={text`Start from`}>
                <Picker
                    options={starts()}
                    value={from()}
                    onChange={(id) => {
                        setFrom(id);
                    }}
                />
            </Field>
        </Dialog>
    );
}
