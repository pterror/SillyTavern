/** @jsxImportSource @st/kit */
import { createMemo, createSignal, createStore, flush, reconcile } from 'solid-js';
import {
    Button,
    Collection,
    Facts,
    Field,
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
} from '@st/kit';
import type { ItemProps, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { Folder, ManagerPorts, ManagerView, Row as TagRow, Sort } from './types.ts';

export function createManager() {
    const [state, setState] = createStore<ManagerView>({ rows: [], sort: 'manual', search: '', status: '' });
    return {
        view: () => state,
        show: (view: ManagerView) => {
            flush(() => setState(reconcile(view, 'id')));
        },
    };
}
export type Manager = ReturnType<typeof createManager>;

const SORTS: readonly { value: Sort; label: Text }[] = [
    { value: 'manual', label: text`Your order` },
    { value: 'alphabetical', label: text`By name` },
    { value: 'by_entries', label: text`Most used first` },
];

const FOLDERS: readonly { value: Folder; label: Text; help: Text }[] = [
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

function itemOf(row: TagRow): ItemProps {
    const badges: Text[] = [];
    if (row.pinned) badges.push(text`Kept at the top`);
    if (row.folder === 'OPEN') badges.push(text`Open folder`);
    if (row.folder === 'CLOSED') badges.push(text`Closed folder`);
    if (row.hidden) badges.push(text`Hidden on cards`);
    if (row.personal) badges.push(text`Personal`);
    return {
        title: text`${row.name}`,
        look: row.thing,
        badges,
        meta: row.approximate ? text`~${row.count}` : text`${row.count}`,
    };
}

function Detail(props: { row: TagRow; old: ManagerPorts }): View {
    return (
        <Section title={text`${props.row.name}`}>
            <Stack>
                <TextField
                    label={text`Name`}
                    value={props.row.name}
                    onChange={(name) => props.old.rename(props.row.id, name)}
                />
                <Select
                    label={text`Folder`}
                    value={props.row.folder}
                    options={FOLDERS}
                    onChange={(folder) => props.old.folder(props.row.id, folder as Folder)}
                />
                <Switch
                    label={text`Show on character cards`}
                    value={!props.row.hidden}
                    onChange={(shown) => props.old.hide(props.row.id, !shown)}
                />
                <Field
                    label={text`Public by default`}
                    help={text`A public tag is written into the card when you export a character; a personal one stays yours. Each character follows this unless you switch the tag on that character.`}
                >
                    <Switch
                        value={!props.row.personal}
                        onChange={(isPublic) => props.old.personal(props.row.id, !isPublic)}
                    />
                </Field>
                <Facts
                    facts={[
                        {
                            label: text`Characters and groups`,
                            value: props.row.approximate ? text`~${props.row.count}` : text`${props.row.count}`,
                        },
                    ]}
                />
                <Row>
                    <Show when={props.row.thing !== undefined}>
                        <Button
                            label={text`Name look`}
                            icon="edit"
                            onPress={() => props.old.openNameStyle(props.row.id)}
                        />
                    </Show>
                    <Button
                        label={text`Delete`}
                        icon="delete"
                        tone="danger"
                        onPress={() => props.old.remove(props.row.id)}
                    />
                </Row>
            </Stack>
        </Section>
    );
}

function ListStatus(props: { view: ManagerView; old: ManagerPorts }): View {
    return (
        <>
            <Show when={props.view.status === 'loading'}>
                <Status tone="busy" text={text`Loading tags…`} />
            </Show>
            <Show when={props.view.status === 'failed'}>
                <Status
                    tone="error"
                    text={text`The tags could not be loaded.`}
                    action={{
                        label: text`Try again`,
                        onPress: () => props.old.read(props.view.rows.some((row) => !row.pinned) ? 'after' : 'reload'),
                    }}
                />
            </Show>
            <Show when={props.view.status === 'paused'}>
                <Status
                    tone="info"
                    text={text`No tag found yet among the ones looked at so far.`}
                    action={{ label: text`Keep looking`, onPress: () => props.old.read('after') }}
                />
            </Show>
            <Show when={props.view.status === 'end' && props.view.rows.length === 0}>
                <Status
                    tone="info"
                    text={
                        props.view.search.trim() === '' ? text`There are no tags yet.` : text`No tags match the search.`
                    }
                />
            </Show>
        </>
    );
}

/**
 * The tag manager page: the tags in a list, loaded as it scrolls, and the chosen one's settings beside it. Alt+Arrow or
 * a drag moves a tag; in another order, that makes the order shown your own.
 */
export function TagManager(props: { manager: Manager; old: ManagerPorts }): View {
    const view = () => props.manager.view();
    const [chosen, setChosen] = createSignal<string | null>(null);
    const byId = createMemo(() => new Map(view().rows.map((row) => [row.id, row])));
    const row = () => {
        const id = chosen();
        return id === null ? undefined : byId().get(id);
    };
    const create = async () => {
        const id = await props.old.create();
        if (id !== null) setChosen(id);
    };
    return (
        <Page
            title={text`Tags`}
            actions={
                <Row>
                    <Button label={text`New tag`} icon="add" onPress={create} />
                    <Button label={text`Remove unused tags`} onPress={() => props.old.prune()} />
                    <Button label={text`Save to a file`} icon="save" onPress={() => props.old.backup()} />
                    <Button label={text`Restore from a file`} onPress={() => props.old.restore()} />
                </Row>
            }
        >
            <Split
                list={
                    <Stack>
                        <TextField
                            label={text`Search tags`}
                            kind="search"
                            value={view().search}
                            onChange={(value) => props.old.search(value)}
                        />
                        <Select
                            label={text`Order`}
                            value={view().sort}
                            options={SORTS}
                            onChange={(sort) => props.old.sort(sort as Sort)}
                        />
                        <Collection
                            label={text`Tags`}
                            items={view().rows.map((each) => each.id)}
                            item={(id) => {
                                const each = byId().get(id);
                                return each === undefined ? { title: text`` } : itemOf(each);
                            }}
                            selected={chosen()}
                            onSelect={setChosen}
                            onReorder={props.old.move}
                            onLoadMore={() => {
                                if (view().status === '') props.old.read('after');
                            }}
                        />
                        <ListStatus view={view()} old={props.old} />
                    </Stack>
                }
                detail={
                    <Show when={row()} fallback={<Note text={text`Choose a tag to change it.`} />}>
                        {(shown) => <Detail row={shown()} old={props.old} />}
                    </Show>
                }
                narrow={row() === undefined ? 'list' : 'detail'}
                onBack={() => setChosen(null)}
                backLabel={text`All tags`}
            />
        </Page>
    );
}
