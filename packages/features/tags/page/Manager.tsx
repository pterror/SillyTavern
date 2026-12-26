/** @jsxImportSource @st/kit */
import { createMemo, createSignal } from 'solid-js';
import {
    Button,
    Collection,
    Facts,
    Field,
    For,
    Note,
    Page,
    Row,
    Section,
    Select,
    Show,
    Split,
    Stack,
    Status,
    Switch,
    TextField,
    chooseFiles,
    download,
} from '@st/kit';
import type { Child, ItemProps, Placement, View } from '@st/kit';
import { useNotices, useTab } from '@st/page/app';
import type { Payload } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { PRUNE_MAX, VIEW } from '../protocol.ts';
import type {
    actions,
    BackupFile,
    Deleted,
    Folder,
    Made,
    ManagerView,
    Restored,
    Row as TagRow,
    Sort,
} from '../protocol.ts';
import { done } from './ask.ts';
import { DeleteTag } from './Delete.tsx';
import { PruneTags, RestoreReport, RestoreTags } from './Maintenance.tsx';

type Actions = typeof actions;

const SORT_OPTIONS: readonly { value: Sort; label: Text }[] = [
    { value: 'manual', label: text`Your order` },
    { value: 'alphabetical', label: text`By name` },
    { value: 'by_entries', label: text`Most used first` },
];

const FOLDER_OPTIONS: readonly { value: Folder; label: Text; help: Text }[] = [
    { value: 'NONE', label: text`Not a folder`, help: text`Its characters show like any others.` },
    {
        value: 'OPEN',
        label: text`Open folder`,
        help: text`Its characters show even when it isn't chosen in the filter.`,
    },
    {
        value: 'CLOSED',
        label: text`Closed folder`,
        help: text`Its characters show only when it is chosen in the filter.`,
    },
];

const countOf = (row: TagRow) => (row.approximate ? text`~${row.count}` : text`${row.count}`);

function itemOf(row: TagRow, isOwn: boolean): ItemProps {
    const badges: Text[] = [];
    if (isOwn) badges.push(text`Kept at the top`);
    if (row.folder === 'OPEN') badges.push(text`Open folder`);
    if (row.folder === 'CLOSED') badges.push(text`Closed folder`);
    if (row.hidden) badges.push(text`Hidden on cards`);
    if (row.personal) badges.push(text`Personal`);
    return { title: text`${row.name}`, look: row.thing, badges, meta: countOf(row) };
}

function Detail(props: {
    row: TagRow;
    edit: (change: Omit<Payload<Actions, 'tags.edit'>, 'id'>) => Promise<unknown>;
    openNameStyle: () => Promise<unknown>;
    remove: () => void;
}): View {
    return (
        <Section title={text`${props.row.name}`}>
            <Stack>
                <TextField
                    label={text`Name`}
                    value={props.row.name}
                    onChange={(name) => {
                        if (name.trim() === '') return Promise.reject(text`A tag needs a name.`);
                        return props.edit({ name });
                    }}
                />
                <Select
                    label={text`Folder`}
                    value={props.row.folder}
                    options={FOLDER_OPTIONS}
                    onChange={(folder) => props.edit({ folder: folder as Folder })}
                />
                <Switch
                    label={text`Show on character cards`}
                    value={!props.row.hidden}
                    onChange={(shown) => props.edit({ hidden: !shown })}
                />
                <Field
                    label={text`Public by default`}
                    help={text`A public tag is written into the card when you export a character; a personal one stays yours. Each character follows this unless you switch the tag on that character.`}
                >
                    <Switch value={!props.row.personal} onChange={(isPublic) => props.edit({ personal: !isPublic })} />
                </Field>
                <Facts facts={[{ label: text`Characters`, value: countOf(props.row) }]} />
                <Row>
                    <Button label={text`Name look`} icon="edit" onPress={() => props.openNameStyle()} />
                    <Button
                        label={text`Delete`}
                        icon="delete"
                        tone="danger"
                        onPress={() => {
                            props.remove();
                        }}
                    />
                </Row>
            </Stack>
        </Section>
    );
}

function ListStatus(props: { view: ManagerView | undefined; isReading: boolean; more: () => void }): View {
    const isEmpty = () => props.view?.more === 'no' && props.view.rows.length + props.view.own.length === 0;
    return (
        <>
            <Show when={props.view === undefined || props.isReading}>
                <Status tone="busy" text={text`Loading tags…`} />
            </Show>
            <Show when={props.view?.more === 'far' && !props.isReading}>
                <Status
                    tone="info"
                    text={text`No tag found yet among the ones looked at so far.`}
                    action={{ label: text`Keep looking`, onPress: () => props.more() }}
                />
            </Show>
            <Show when={isEmpty()}>
                <Status
                    tone="info"
                    text={
                        props.view?.search.trim() === ''
                            ? text`There are no tags yet.`
                            : text`No tags match the search.`
                    }
                />
            </Show>
        </>
    );
}

/** What a dialog asks: drawn until `close` is called. */
type Asking = (close: () => void) => Child;

/**
 * The tag manager page: the tags in a list, read as it scrolls, and the chosen one's settings beside it. Alt+Arrow or
 * a drag moves a tag; in another order, that makes the order shown the user's own. `openNameStyle`: the look of a
 * thing's name; it rejects if that can't be opened.
 */
export function TagManager(props: { openNameStyle: (thing: string) => Promise<unknown> }): View {
    const { client } = useTab();
    const notices = useNotices();
    const view = client.view<ManagerView>(VIEW);
    const [chosen, setChosen] = createSignal<string | null>(null);
    const [typed, setTyped] = createSignal<string | null>(null);
    const [isReading, setIsReading] = createSignal(false);
    const [asking, setAsking] = createSignal<Asking | null>(null);
    const ask = (dialog: Asking) => setAsking(() => dialog);
    const shownDialog = createMemo(() => asking()?.(() => setAsking(null)) ?? null);
    const send = <T extends keyof Actions>(type: T, payload: Payload<Actions, T>, file?: Upload) =>
        done(client.send(type, payload, file));

    const own = createMemo(() => new Set((view()?.own ?? []).map((row) => row.id)));
    const rows = createMemo(() => {
        const shown = view();
        return shown === undefined ? [] : [...shown.own, ...shown.rows];
    });
    const byId = createMemo(() => new Map(rows().map((row) => [row.id, row])));
    const row = () => byId().get(chosen() ?? '');

    // What is typed while a search runs is searched for next. Kept beside `typed`, which reads as before until the
    // next flush.
    let wanted: string | null = null;
    let isSearching = false;
    const searchFor = async (typedNow: string) => {
        setTyped(typedNow);
        wanted = typedNow;
        if (isSearching) return;
        isSearching = true;
        try {
            while (wanted !== null) {
                const search: string = wanted;
                wanted = null;
                // oxlint-disable-next-line no-await-in-loop -- one after the other
                await send('tags.search', { search });
            }
        } catch (why) {
            wanted = null;
            notices.failed(why as Text);
        } finally {
            isSearching = false;
            setTyped(null);
        }
    };
    const readOn = async () => {
        if (isReading() || view()?.more === 'no') return;
        setIsReading(true);
        try {
            await send('tags.more', {});
        } finally {
            setIsReading(false);
        }
    };

    const create = async () => {
        setChosen(((await send('tags.create', {})) as Made).id);
    };
    const prune = async () => {
        const count = (await send('tags.unused', {})) as number;
        if (count === 0) {
            notices.show({ tone: 'info', text: text`No unused tags found.` });
            return;
        }
        ask((close) => (
            <PruneTags
                count={count}
                close={close}
                prune={async () => {
                    for (let left = count; left > 0;) {
                        const pruned = (await send('tags.prune', { limit: Math.min(left, PRUNE_MAX) })) as number;
                        if (pruned === 0) break;
                        left -= pruned;
                    }
                }}
            />
        ));
    };
    const backup = async () => {
        const file = (await send('tags.backup', {})) as BackupFile;
        download(file.fileName, file.json, 'application/json');
    };
    const restoreFrom = async (file: Upload, overwrite: boolean) => {
        const { warnings } = (await send('tags.restore', { overwrite }, file)) as Restored;
        if (warnings.length === 0) {
            notices.show({ tone: 'ok', text: text`Tags restored.` });
            return;
        }
        notices.show({
            tone: 'warning',
            text: text`Tags restored, but not all of the backup.`,
            lasting: true,
            action: {
                label: text`What wasn't`,
                onPress: () => void ask((close) => <RestoreReport lines={warnings} close={close} />),
            },
        });
    };
    const restore = async () => {
        const [file] = await chooseFiles({ accept: '.json' });
        if (file === undefined) return;
        if (rows().length === 0 && view()?.search === '') await restoreFrom(file, false);
        else ask((close) => <RestoreTags restore={(overwrite) => restoreFrom(file, overwrite)} close={close} />);
    };
    const remove = (tag: TagRow) =>
        ask((close) => (
            <DeleteTag
                tag={tag}
                close={close}
                remove={async (mergeInto) => {
                    const { id, name } = tag;
                    const deleted = (await send('tags.delete', { id, mergeInto: mergeInto?.id ?? null })) as Deleted;
                    const into = deleted.into as Data | null;
                    if (into === null) notices.show({ tone: 'ok', text: text`“${name}” deleted.` });
                    else if (into === mergeInto?.name)
                        notices.show({ tone: 'ok', text: text`“${name}” deleted and merged into “${into}”.` });
                    else
                        notices.show({
                            tone: 'ok',
                            text: text`“${name}” deleted and merged into “${into}”, which “${mergeInto!.name}” had been merged into.`,
                        });
                }}
            />
        ));
    const move = (id: string, placement: Placement) =>
        send(
            'tags.move',
            'before' in placement
                ? { id, anchor: placement.before, side: 'before' }
                : { id, anchor: placement.after, side: 'after' },
        );

    return (
        <Page
            title={text`Tags`}
            actions={
                <Row>
                    <Button label={text`New tag`} icon="add" onPress={create} />
                    <Button label={text`Remove unused tags`} onPress={prune} />
                    <Button label={text`Save to a file`} icon="save" onPress={backup} />
                    <Button label={text`Restore from a file`} onPress={restore} />
                </Row>
            }
            status={
                <Show when={(view()?.failed.length ?? 0) > 0}>
                    <Stack>
                        <For each={view()?.failed ?? []}>
                            {(why) => <Status tone="warning" text={text`${why as Data}`} />}
                        </For>
                        <Button label={text`Close`} icon="clear" onPress={() => send('tags.dismissFailed', {})} />
                    </Stack>
                </Show>
            }
        >
            <Split
                list={
                    <Stack>
                        <TextField
                            label={text`Search tags`}
                            kind="search"
                            value={typed() ?? view()?.search ?? ''}
                            onChange={(value) => void searchFor(value)}
                        />
                        <Select
                            label={text`Order`}
                            value={view()?.sort ?? 'manual'}
                            options={SORT_OPTIONS}
                            onChange={(sort) => send('tags.sort', { sort: sort as Sort })}
                        />
                        <Collection
                            label={text`Tags`}
                            items={rows().map((each) => each.id)}
                            item={(id) => {
                                const each = byId().get(id);
                                return each === undefined ? { title: text`` } : itemOf(each, own().has(id));
                            }}
                            selected={chosen()}
                            onSelect={setChosen}
                            onReorder={move}
                            onLoadMore={() => {
                                if (view()?.more === 'yes') void readOn();
                            }}
                        />
                        <ListStatus view={view()} isReading={isReading()} more={() => void readOn()} />
                    </Stack>
                }
                detail={
                    <Show when={row()} fallback={<Note text={text`Choose a tag to change it.`} />}>
                        {(shown) => (
                            <Detail
                                row={shown()}
                                edit={(change) => send('tags.edit', { id: shown().id, ...change })}
                                openNameStyle={() => props.openNameStyle(shown().thing)}
                                remove={() => void remove(shown())}
                            />
                        )}
                    </Show>
                }
                narrow={row() === undefined ? 'list' : 'detail'}
                onBack={() => setChosen(null)}
                backLabel={text`All tags`}
            />
            {shownDialog()}
        </Page>
    );
}
