/** @jsxImportSource @st/kit */
import { Button, For, Name, Note, Popover, Push, Row, Section, Show, Stack, Status } from '@st/kit';
import type { View } from '@st/kit';
import { onCleanup } from 'solid-js';
import type { Accessor } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { AppClient } from '@st/page/app';
import { VIEW } from '../protocol.ts';
import type { Cut, Label, Opener, PanelView, PanelEntry, Where } from '../protocol.ts';

import type { OpenedPanel } from './opened.ts';

export type { OpenedPanel };

const FIELDS: Record<string, Text> = {
    personaDescription: text`your persona's description`,
    characterDescription: text`the character's description`,
    characterPersonality: text`the character's personality`,
    characterDepthPrompt: text`the character's note`,
    scenario: text`the scenario`,
    creatorNotes: text`the creator's notes`,
};

const INJECTS: Record<string, Text> = {
    note: text`the author's note`,
    quiet: text`the instruction for this reply`,
};

const CUT_REASONS: Record<Cut['reason'], Text> = {
    budget: text`Budget full`,
    chance: text`Failed probability roll`,
    group: text`Lost to another entry in its inclusion group`,
};

type Ports = {
    /** A message's number in the line it is shown in; null if it isn't in it. */
    messageNumber: (message: string) => number | null;
    openEntryAt: (book: string, entry: string) => void;
    onClose: () => void;
};

const listed = (parts: readonly Text[]): Text => parts.reduce((all, part) => text`${all}, ${part}`);

/** The worldbuilding entries a reply used and those left out, against what opened it. */
export function Activations(props: Ports & { client: AppClient; openedPanel: OpenedPanel | null }) {
    const view = props.client.view<PanelView>(VIEW);
    // Keyed by the opening, so another reply's opening draws a panel of its own.
    return (
        <For each={props.openedPanel === null ? [] : [props.openedPanel]}>
            {(opened) => (
                <Panel
                    client={props.client}
                    opened={opened}
                    view={view}
                    messageNumber={props.messageNumber}
                    openEntryAt={props.openEntryAt}
                    onClose={props.onClose}
                />
            )}
        </For>
    );
}

function Labelled(props: { label: Label }): View {
    return (
        <Show when={props.label.thing} fallback={text`${props.label.text}`}>
            {(thing) => <Name name={props.label.text} thing={thing()} />}
        </Show>
    );
}

function Panel(props: Ports & { client: AppClient; opened: OpenedPanel; view: Accessor<PanelView | undefined> }) {
    void props.client.send('activations.open', { message: props.opened.message });
    onCleanup(() => void props.client.send('activations.close', {}));

    const shown = () => {
        const live = props.view();
        return live && live.message === props.opened.message ? live : null;
    };

    const where = (matchedIn: Where): Text => {
        if ('message' in matchedIn) {
            const n = props.messageNumber(matchedIn.message);
            return n === null ? text`an earlier message` : text`message #${n}`;
        }
        if ('field' in matchedIn) return FIELDS[matchedIn.field] ?? text`the character card`;
        return INJECTS[matchedIn.inject] ?? text`an added instruction`;
    };

    const reason = (entry: PanelEntry): Text | null => {
        switch (entry.reason) {
            case 'always':
                return text`Constant`;
            case 'sticky':
                return text`Sticky, from an earlier reply`;
            case 'decorator':
                return text`Activated by @@activate in its text`;
            case 'key': {
                const found = entry.keys.filter((k) => k.where.length > 0);
                if (found.length === 0) return null;
                return found
                    .map((k) => text`“${k.key}” in ${listed(k.where.map(where))}`)
                    .reduce((all, one) => text`${all}; ${one}`);
            }
        }
    };

    const open = (opener: NonNullable<Opener>) => {
        props.onClose();
        props.openEntryAt(opener.book, opener.entry);
    };

    const Head = (head: { label: Label; world: Label; open: Opener }) => (
        <Row>
            <Show when={head.open} fallback={<Labelled label={head.label} />}>
                {(opener) => (
                    <Button
                        label={text`${head.label.text}`}
                        look={head.label.thing ?? undefined}
                        onPress={() => open(opener())}
                    />
                )}
            </Show>
            <Push>
                <Labelled label={head.world} />
            </Push>
        </Row>
    );

    return (
        <Popover title={text`World Entries Used`} anchor={props.opened.anchor} onClose={props.onClose}>
            <Show when={shown()} fallback={<Status tone="busy" text={text`Loading…`} />}>
                {(panel) => (
                    <Stack>
                        <Show when={panel().entries.length === 0}>
                            <Note text={text`No entries used.`} />
                        </Show>
                        <For each={panel().entries}>
                            {(entry) => (
                                <Stack>
                                    <Head label={entry.label} world={entry.world} open={entry.open} />
                                    <Show when={reason(entry)}>{(why) => <Note text={why()} />}</Show>
                                    <Show when={entry.via.length > 0}>
                                        <Note
                                            text={text`Via ${listed(
                                                entry.via
                                                    .flatMap((i) => panel().entries[i] ?? [])
                                                    .map((by) => text`${by.label.text}`),
                                            )}`}
                                        />
                                    </Show>
                                </Stack>
                            )}
                        </For>
                        <Show when={panel().cut.length > 0}>
                            <Section title={text`Left Out`}>
                                <For each={panel().cut}>
                                    {(cut) => (
                                        <Stack>
                                            <Head label={cut.label} world={cut.world} open={cut.open} />
                                            <Note text={CUT_REASONS[cut.reason]} />
                                        </Stack>
                                    )}
                                </For>
                            </Section>
                        </Show>
                    </Stack>
                )}
            </Show>
        </Popover>
    );
}
