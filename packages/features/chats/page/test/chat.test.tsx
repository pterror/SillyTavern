import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { text } from '@st/protocol/text';
import { toElement, viewOf } from '@st/kit/host';
import { byRole, nameOf, press, reach, theOne, type } from '@st/kit/testing';
import type { ActionResult } from '@st/page/app';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { BOX_VIEW, CHANGES_VIEW, EDITS_VIEW } from '../../protocol.ts';
import type { BoxView, Change, ChangesView, EditsView, KeptMessage, MessagesView } from '../../protocol.ts';
import { CHAT_ACTIONS, Chat, runByKey } from '../index.ts';
import type { ChatPage, ChatPorts, RunningReply } from '../index.ts';
import { PLACED } from '../actions.ts';
import { WRITING_FIRST } from '../written.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const message = (id: string, said: string, more: Partial<KeptMessage> = {}): KeptMessage => ({
    message: id,
    speaker: '7',
    role: 'assistant',
    hidden: false,
    text: data(said),
    date: null,
    index: 0,
    count: 1,
    bookmarks: [],
    extra: {},
    ...more,
});
const LINE: NonNullable<MessagesView> = {
    history: '1',
    at: 'c',
    more: false,
    blocks: [],
    end: [
        message('a', 'Hello.'),
        message('b', 'What now?', { role: 'user', speaker: 'nobody', name: data('Ana') }),
        message('c', 'The rain stops.', { index: 1, count: 2 }),
    ],
    notes: { blocks: [], end: { tokens: [3, 4, null] } },
    triggers: { blocks: [], end: null },
    speakers: { 7: { avatar: 'mira.png', name: data('Mira'), picture: null } },
    macros: [],
    nameStyles: { styles: {}, things: {} } as unknown as NonNullable<MessagesView>['nameStyles'],
    present: [{ id: '7', avatar: 'mira.png', name: data('Mira'), muted: false }],
};

function mount(
    line: NonNullable<MessagesView>,
    options: {
        edits?: Record<string, string>;
        replies?: RunningReply[];
        changes?: Change[];
        /** How many other lines go through each state. */
        others?: number;
        /** Whether what is edited still is a card's greeting. */
        isOfCard?: boolean;
        typed?: string;
        /** What adding a version answers. */
        added?: { message: string; same?: true };
    } = {},
) {
    const [shown, setLine] = createSignal(line);
    const views: Record<string, () => unknown> = {
        [BOX_VIEW]: () =>
            ({
                history: '1',
                owner: { message: 'c' },
                text: options.typed ?? '',
                files: [],
                includes: null,
            }) satisfies BoxView,
        [EDITS_VIEW]: () => ({ history: '1', edits: options.edits ?? {}, includes: {} }) satisfies EditsView,
        [CHANGES_VIEW]: () =>
            ({
                history: '1',
                changes: options.changes ?? [],
                about: {
                    'present:7': { name: data('Mira'), isGone: false },
                    'present:8': { name: data('Oren'), isGone: false },
                },
            }) satisfies ChangesView,
    };
    const [running] = createSignal<readonly RunningReply[]>(options.replies ?? []);
    const did: [string, unknown][] = [];
    const answer = async (type: string, payload: unknown): Promise<ActionResult> => {
        did.push([type, payload]);
        const others = options.others ?? 0;
        if (options.isOfCard === true && type === 'messages.finishEdit' && !('card' in (payload as object)))
            return { ok: true, outcome: { others: 0, done: false, greeting: true } };
        if (type === 'messages.addSwipe') return { ok: true, outcome: options.added ?? { message: 'new' } };
        if (type === 'chats.deleteBookmark')
            return { ok: true, outcome: { message: 'b', name: 'The gate', follow: true } };
        if (others > 0 && !('how' in (payload as object))) return { ok: true, outcome: { others, done: false } };
        return { ok: true, outcome: { binned: 'bin', cut: 'cut' } };
    };
    const client: Client = {
        send: answer,
        view: <T,>(key: string) => (views[key] ?? (() => undefined)) as unknown as () => T | undefined,
        keptView: <T,>() => ({ now: shown as unknown as () => T | undefined, before: () => undefined }),
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const ports: ChatPorts = {
        replies: () => ({
            running,
            start: (asked) => answer('start', asked),
            stop: (reply) => answer('stop', reply),
            dismiss: (reply) => answer('dismiss', reply),
            save: (reply) => answer('save', reply),
            failed: () => [],
            deleteFailed: (_history, ids) => answer('deleteFailed', ids),
            failedAnswer: async () => '',
            automatic: () => false,
            setAutomatic: (on) => answer('automatic', on),
        }),
        characters: () => async () => [{ id: '8', name: data('Oren') }],
        lorebooks: () => [],
        mediaAllowed: () => false,
        editCharacter: async (character) => void did.push(['editCharacter', character]),
        showPicture: (character) => void did.push(['showPicture', character]),
        promptPart: () => null,
        openSetting: () => {},
        settingLabel: (setting) => (setting === 'temp' ? text`Temperature` : null),
        undoDelete: (_client, history, deleted) => answer('undoDelete', { history, deleted }),
        brought: () => null as never,
        entriesUsed: () => null as never,
        versions: () => null as never,
        attachable: async (file) => file,
        prompt: () => ({ next: async () => null as never, of: async () => null as never }),
        copy: async (copied) => void did.push(['copy', copied]),
        unconfirmed: { take: () => [], place: () => ({ keep: () => {}, clear: () => {}, leave: () => {} }) },
        isTabOpen: () => false,
        animated: () => false,
        newId: () => 'new',
    };
    let page: ChatPage | undefined;
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <TabProvider
                value={{
                    id: 'tab',
                    session: () => 's',
                    client,
                    active: () => true,
                    openPage: async () => ({ error: 'no tabs' }),
                }}
            >
                {toElement(
                    viewOf(Chat, {
                        ports,
                        attach: (attached) => {
                            page = attached;
                            return () => {};
                        },
                        nowhere: () => null as never,
                    }),
                )}
            </TabProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const article = (at: number) => byRole(host, 'article').at(at)!;
    return { host, did, article, setLine, page: () => page! };
}

const use = (root: ParentNode, button: string) => {
    press(theOne(root, 'button', button), 'Enter');
};
// Those that can be pressed: the end of a message's row keeps its room while the message is edited, unseen and inert.
const buttons = (root: ParentNode) =>
    byRole(root, 'button')
        .filter((button) => button.closest('[inert]') === null)
        .map(nameOf);
const running = (more: Partial<RunningReply>): RunningReply => ({
    id: 'r1',
    turn: 0,
    type: 'normal',
    after: 'c',
    into: null,
    here: true,
    speaker: { id: '7', avatar: 'mira.png', name: 'Mira' },
    text: data('A new'),
    reasoning: data(''),
    error: null,
    unsent: null,
    unsaved: false,
    ...more,
});

test('shows the messages in order, with what can be done at each', () => {
    const { host, article } = mount(LINE);
    expect(byRole(host, 'article')).toHaveLength(3);
    expect(article(0).textContent).toContain('Mira');
    expect(article(1).textContent).toContain('Ana');
    expect(buttons(article(1))).toEqual(['Edit', 'Copy', 'Bookmark', 'Delete this message', 'More', 'Swipe right']);
    expect(buttons(article(2))).toEqual([
        'Edit',
        'Copy',
        'Bookmark',
        'Delete',
        'Continue',
        'Regenerate',
        'More',
        'Swipe left',
        '2 of 2',
        'Swipe right',
    ]);
});

test('every action on a message has a control at the message', () => {
    const { reply, versionBefore, versionAfter, message: buttonsOf, messageMenu, outside, editingEnd } = PLACED;
    // The editor's own buttons, and the count beside the name.
    const edit = ['message.acceptEdit', 'message.dropEdit', 'message.entries'];
    const placed: string[] = [
        ...reply,
        ...versionBefore,
        ...versionAfter,
        ...buttonsOf,
        ...messageMenu,
        ...edit,
        ...editingEnd,
        ...outside,
    ];
    const missing = CHAT_ACTIONS.filter(({ id, about }) => about === 'message' && !placed.includes(id));
    expect(missing.map(({ id }) => id)).toEqual([]);
});

test('another version is shown by its button, and written after the last one', async () => {
    const { did, article } = mount(LINE);
    use(article(2), 'Swipe left');
    await vi.waitFor(() =>
        expect(did).toContainEqual(['messages.show', { history: '1', to: { message: 'c' }, side: 'before' }]),
    );
    use(article(2), 'Swipe right');
    await vi.waitFor(() => expect(did).toContainEqual(['start', { type: 'swipe', history: '1', at: 'c' }]));
});

test('another version of an earlier reply is written at that reply, which is not regenerated or continued', async () => {
    const { did, article } = mount({
        ...LINE,
        at: 'd',
        end: [...LINE.end, message('d', 'And then?', { role: 'user', speaker: 'nobody', name: data('Ana') })],
        notes: { blocks: [], end: { tokens: [3, 4, null, 2] } },
    });
    expect(buttons(article(2))).toEqual([
        'Edit',
        'Copy',
        'Bookmark',
        'Delete this message',
        'More',
        'Swipe left',
        '2 of 2',
        'Swipe right',
    ]);
    use(article(2), 'Swipe right');
    await vi.waitFor(() => expect(did).toContainEqual(['start', { type: 'swipe', history: '1', at: 'c' }]));
});

const written = (root: ParentNode) => theOne(root, 'textbox', 'New message');

test('past the last version of a message of the user’s, the next one is written in its place', async () => {
    const { host, did, article, page } = mount(LINE);
    use(article(1), 'Swipe right');
    expect(byRole(host, 'article')).toHaveLength(2);
    expect(article(1).textContent).toContain('Ana');
    expect(article(1).textContent).toContain('2 of 2');
    expect(buttons(article(1))).toEqual(['Done', 'Cancel', 'Swipe left']);
    expect(page().where()).toEqual({ history: '1', at: 'a' });
    await expect(page().send()).rejects.toBe(WRITING_FIRST);
    expect(did).toEqual([]);

    type(written(article(1)), 'Instead.');
    use(article(1), 'Done');
    await vi.waitFor(() => expect(did.at(-1)).toEqual(['start', { type: 'normal', history: '1', at: 'new' }]));
    expect(did[0]).toEqual([
        'messages.addSwipe',
        { history: '1', beside: { message: 'b' }, message: { as: 'user', text: 'Instead.' } },
    ]);
    expect(byRole(host, 'article')).toHaveLength(3);
});

test('a version being written is left by Done with nothing typed, Cancel, and Swipe left', async () => {
    for (const leave of ['Done', 'Cancel', 'Swipe left']) {
        const { host, did, article } = mount(LINE);
        use(article(1), 'Swipe right');
        expect(byRole(host, 'article'), leave).toHaveLength(2);
        use(article(1), leave);
        // oxlint-disable-next-line no-await-in-loop -- one page after another
        await vi.waitFor(() => expect(byRole(host, 'article'), leave).toHaveLength(3));
        expect(did, leave).toEqual([]);
    }
});

test('the next version of the first message is written too, as its speaker’s, and gets no reply', async () => {
    const { host, did, article } = mount(LINE);
    use(article(0), 'Swipe right');
    expect(byRole(host, 'article')).toHaveLength(1);
    expect(article(0).textContent).toContain('Mira');
    type(written(article(0)), 'Good evening.');
    use(article(0), 'Done');
    await vi.waitFor(() => expect(byRole(host, 'article')).toHaveLength(3));
    expect(did).toEqual([
        [
            'messages.addSwipe',
            {
                history: '1',
                beside: { message: 'a' },
                message: { as: 'character', text: 'Good evening.', speaker: '7' },
            },
        ],
    ]);
});

test('a version written with the words of another is that one, shown with its line, and gets no reply', async () => {
    const { did, article } = mount(LINE, { added: { message: 'other', same: true } });
    use(article(1), 'Swipe right');
    type(written(article(1)), 'What now?');
    use(article(1), 'Done');
    await vi.waitFor(() => expect(did.at(-1)).toEqual(['messages.show', { history: '1', to: { message: 'other' } }]));
    expect(did.map(([did]) => did)).toEqual(['messages.addSwipe', 'messages.show']);
});

test('what was typed for a message that leaves the line goes to the text box', async () => {
    const { host, did, article, setLine } = mount(LINE);
    use(article(1), 'Swipe right');
    type(written(article(1)), 'Kept.');
    setLine({ ...LINE, at: 'a', end: LINE.end.slice(0, 1), notes: { blocks: [], end: { tokens: [3] } } });
    flush();
    await vi.waitFor(() => expect(did.map(([, sent]) => (sent as { text?: string }).text)).toContain('Kept.'));
    expect(byRole(host, 'textbox', 'New message')).toHaveLength(0);
    expect(byRole(host, 'article')).toHaveLength(1);
    expect(host.textContent).toContain('was moved to the text box.');
});

test('a key held down goes through the versions and does not begin writing one', () => {
    const { host, page } = mount({ ...LINE, at: 'b', end: LINE.end.slice(0, 2) });
    const swipe = CHAT_ACTIONS.find(({ id }) => id === 'chat.swipeRight')!;
    expect(runByKey(page(), swipe, 'page', true)).toBe(true);
    flush();
    expect(byRole(host, 'textbox', 'New message')).toHaveLength(0);
    expect(runByKey(page(), swipe, 'page')).toBe(true);
    flush();
    expect(byRole(host, 'textbox', 'New message')).toHaveLength(1);
});

test('a message above the newest shows which of its versions it is, and hides its buttons until pointed at', () => {
    const { article } = mount({ ...LINE, end: [message('a', 'Hello.', { count: 3 }), ...LINE.end.slice(1)] });
    const quiet = [...article(0).querySelectorAll('[data-quiet]')];
    const seen = byRole(article(0), 'button').filter((button) => !quiet.some((each) => each.contains(button)));
    expect(seen.map(nameOf)).toEqual(['1 of 3']);
    expect(article(1).textContent).not.toContain(' of 1');
    expect(article(2).querySelector('[data-quiet]')).toBeNull();
});

test('at a start, the greeting shown is what is answered, stored or not', async () => {
    const greeting = { speaker: '7', id: 0 };
    const start = { ...LINE, at: null, notes: { blocks: [], end: { tokens: [null] } } };
    const stored = mount({ ...start, end: [message('a', 'Hello.')] });
    use(stored.host, 'Send');
    await vi.waitFor(() => expect(stored.did).toContainEqual(['start', { type: 'normal', history: '1', at: 'a' }]));

    const { message: _none, ...unstored } = message('a', 'Hello.');
    const card = mount({ ...start, end: [{ ...unstored, message: null, greeting }] });
    use(card.host, 'Send');
    await vi.waitFor(() =>
        expect(card.did).toContainEqual(['start', { type: 'normal', history: '1', at: null, greeting }]),
    );
});

test('a deleted message comes back by Undo, with the tab where it was', async () => {
    const { host, did, article } = mount(LINE);
    use(article(1), 'Delete this message');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    expect(did).toContainEqual(['messages.delete', { history: '1', message: 'b', what: 'range' }]);
    use(host, 'Undo');
    await vi.waitFor(() => expect(byRole(host, 'button', 'Undo')).toEqual([]));
    expect(did.slice(-2)).toEqual([
        ['undoDelete', { history: '1', deleted: { binned: 'bin', cut: 'cut' } }],
        ['chats.open', { history: '1', at: 'c' }],
    ]);
});

test('above the end, a message can go alone or with what follows it; at the end there is one delete', async () => {
    const { host, did, article } = mount(LINE);
    // A menu's items are there once it is open.
    const deletes = async (at: number) => {
        await reach(theOne(article(at), 'button', 'More'));
        use(article(at), 'More');
        await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'));
        const names = byRole(article(at), 'menuitem')
            .map(nameOf)
            .filter((name) => name.startsWith('Delete'));
        press(document.activeElement!, 'Escape');
        await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).not.toBe('menuitem'));
        return names;
    };
    expect(await deletes(2)).toEqual(['Delete']);
    expect(await deletes(1)).toEqual(['Delete this message', 'Delete From Here']);
    use(article(1), 'More');
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'));
    press(theOne(article(1), 'menuitem', 'Delete From Here'), 'Enter');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    // One change for all of them.
    expect(did).toEqual([['messages.delete', { history: '1', message: 'b', what: 'swipe' }]]);
    expect(host.textContent).toContain('Messages deleted.');
});

test('a message’s row shows whether it has a bookmark, and sets or removes it, with Undo', async () => {
    const [first, second, third] = LINE.end;
    const marked = { ...second!, bookmarks: [{ id: '5', name: data('The gate') }] };
    const { did, article, host } = mount({ ...LINE, end: [first!, marked, third!] });
    const icon = (at: number, name: string) =>
        theOne(article(at), 'button', name).querySelector('[data-icon]')?.getAttribute('data-icon');
    expect([icon(0, 'Bookmark'), icon(1, 'Remove Bookmark')]).toEqual(['bookmark-empty', 'bookmark']);
    expect(buttons(article(1))).toEqual([
        'Edit',
        'Copy',
        'Remove Bookmark',
        'Delete this message',
        'More',
        'Swipe right',
    ]);
    expect(article(1).textContent).toContain('Bookmark: The gate');

    use(article(0), 'Bookmark');
    await vi.waitFor(() => expect(did).toContainEqual(['chats.bookmark', { history: '1', message: 'a' }]));
    use(article(1), 'Remove Bookmark');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    expect(did.at(-1)).toEqual(['chats.deleteBookmark', { history: '1', bookmark: '5', onlyBare: true }]);
    expect(host.textContent).toContain('Bookmark removed.');
    use(host, 'Undo');
    await vi.waitFor(() =>
        expect(did.at(-1)).toEqual(['chats.bookmark', { history: '1', message: 'b', name: 'The gate', follow: true }]),
    );
});

test('a message other lines have too asks there whether it goes from all of them', async () => {
    const { host, did, article } = mount(LINE, { others: 2 });
    use(article(1), 'Delete this message');
    await vi.waitFor(() => expect(article(1).textContent).toContain('This is also part of 2 other lines.'));
    expect(byRole(host, 'button', 'Undo')).toEqual([]);
    use(article(1), 'Cancel');
    await vi.waitFor(() => expect(article(1).textContent).not.toContain('other lines'));
    expect(did).toHaveLength(1);

    use(article(1), 'Delete this message');
    await vi.waitFor(() => theOne(article(1), 'button', 'Delete from All Lines'));
    use(article(1), 'Delete from This Line Only');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    expect(did.at(-1)).toEqual(['messages.delete', { history: '1', message: 'b', what: 'range', how: 'beside' }]);
});

test('a reply being written shows its text and can be stopped where it is', async () => {
    const { did, article, host } = mount(LINE, { replies: [running({})] });
    expect(byRole(host, 'article')).toHaveLength(4);
    expect(article(3).textContent).toContain('A new');
    expect(buttons(article(3))).toEqual(['Stop']);
    expect(buttons(article(2))).not.toContain('Regenerate');
    use(article(3), 'Stop');
    await vi.waitFor(() => expect(did).toContainEqual(['stop', 'r1']));
});

test('stopping leaves the replies on other lines', async () => {
    const elsewhere = running({ id: 'r2', after: 'on-another-line', here: false });
    const alone = mount(LINE, { replies: [elsewhere] });
    expect(byRole(alone.host, 'button', 'Stop')).toEqual([]);
    expect(buttons(alone.article(2))).toContain('Regenerate');

    const { did, article } = mount(LINE, { replies: [elsewhere, running({})] });
    use(article(3), 'Stop');
    await vi.waitFor(() => expect(did).toContainEqual(['stop', 'r1']));
    expect(did).not.toContainEqual(['stop', 'r2']);
});

test('a reply that failed says why, until it is dismissed', async () => {
    const { did, article } = mount(LINE, { replies: [running({ text: null, error: data('No model') })] });
    expect(article(3).textContent).toContain('No reply: No model');
    use(article(3), 'Dismiss');
    await vi.waitFor(() => expect(did).toContainEqual(['dismiss', 'r1']));
});

test('an edit begun before a reload is still open; canceling it leaves the message, with Undo', async () => {
    const { did, article, host } = mount(LINE, { edits: { b: 'What then?' } });
    expect(buttons(article(1))).toEqual(['Done', 'Cancel', 'Save to New Branch', 'Copy', 'Delete this message']);
    use(article(1), 'Cancel');
    await vi.waitFor(() => expect(did).toContainEqual(['messages.dropEdit', { history: '1', of: { message: 'b' } }]));
    expect(did.map(([type]) => type)).not.toContain('messages.finishEdit');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    use(host, 'Undo');
    await vi.waitFor(() =>
        expect(did.at(-1)).toEqual([
            'messages.draftEdit',
            expect.objectContaining({ of: { message: 'b' }, text: 'What then?' }),
        ]),
    );
});

test('an edit is saved to a new branch, whoever else has the message, and Undo goes back to where the line ended', async () => {
    const { did, article, host } = mount(LINE, { edits: { b: 'What then?' }, others: 2 });
    use(article(1), 'Save to New Branch');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    // The view here keeps the edit, which a page then goes on finishing.
    expect(did).toContainEqual(['messages.finishEdit', { history: '1', of: { message: 'b' }, branch: true }]);
    expect(host.textContent).toContain('Saved to a new branch.');
    use(host, 'Undo');
    await vi.waitFor(() => expect(did.at(-1)).toEqual(['chats.open', { history: '1', at: LINE.at }]));

    // Without anything typed there is nothing to save, and the message says so.
    const unchanged = mount(LINE);
    use(unchanged.article(1), 'Edit');
    await vi.waitFor(() => theOne(unchanged.article(1), 'button', 'Save to New Branch'));
    use(unchanged.article(1), 'Save to New Branch');
    await vi.waitFor(() => expect(unchanged.article(1).textContent).toContain('Nothing is changed yet.'));
    expect(unchanged.did).toEqual([]);
});

test('a greeting nobody has replied to is edited like any message, and stored only once it is changed', async () => {
    const greeting = { speaker: '7', id: 0 };
    const line = {
        ...LINE,
        at: null,
        end: [message('unused', 'Hello.', { message: null, greeting, count: 2 })],
        notes: { blocks: [], end: { tokens: [3] } },
    };
    const unchanged = mount(line);
    use(unchanged.article(0), 'Edit');
    await vi.waitFor(() =>
        expect(buttons(unchanged.article(0))).toEqual(['Done', 'Cancel', 'Save to New Branch', 'Copy']),
    );
    use(unchanged.article(0), 'Done');
    await vi.waitFor(() => expect(buttons(unchanged.article(0))).toContain('Edit'));
    expect(unchanged.did).toEqual([]);

    const changed = mount(line, { edits: { 'greeting/7/0': 'Hello there.' } });
    use(changed.article(0), 'Done');
    await vi.waitFor(() =>
        expect(changed.did).toContainEqual(['messages.finishEdit', { history: '1', of: { greeting } }]),
    );
});

test('an edit of what still is the card’s greeting asks there whether the card’s changes too', async () => {
    const greeting = { speaker: '7', id: 0 };
    const line = {
        ...LINE,
        at: null,
        end: [message('unused', 'Hello.', { message: null, greeting, count: 2 })],
        notes: { blocks: [], end: { tokens: [3] } },
    };
    const edits = { 'greeting/7/0': 'Hello there.' };
    const { did, article, host } = mount(line, { edits, isOfCard: true });
    use(article(0), 'Done');
    await vi.waitFor(() => expect(article(0).textContent).toContain('This is Mira’s greeting.'));
    expect(buttons(article(0))).toEqual([
        'Done',
        'Cancel',
        'Save to New Branch',
        'Change Character’s Greeting',
        'Change Here Only',
    ]);
    expect(did).toEqual([['messages.finishEdit', { history: '1', of: { greeting } }]]);
    use(article(0), 'Change Character’s Greeting');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    // The view here keeps the edit, which a page then goes on finishing.
    expect(did).toContainEqual(['messages.finishEdit', { history: '1', of: { greeting }, card: true }]);
    expect(host.textContent).toContain('Greeting changed.');
    use(host, 'Undo');
    await vi.waitFor(() =>
        expect(did).toContainEqual([
            'messages.greetingText',
            { history: '1', of: { greeting }, text: 'Hello.', how: 'inPlace' },
        ]),
    );

    // Only here is an edit like any other: nothing offers to take it back.
    const here = mount(line, { edits, isOfCard: true });
    use(here.article(0), 'Done');
    await vi.waitFor(() => theOne(here.article(0), 'button', 'Change Here Only'));
    use(here.article(0), 'Change Here Only');
    await vi.waitFor(() =>
        expect(here.did).toContainEqual(['messages.finishEdit', { history: '1', of: { greeting }, card: false }]),
    );
    expect(byRole(here.host, 'button', 'Undo')).toEqual([]);

    // A message stored from it that other lines have too is then asked about those.
    const stored = { ...LINE, end: [message('a', 'Hello.', { extra: { greeting_id: 0 } }), ...LINE.end.slice(1)] };
    const both = mount(stored, { edits: { a: 'Hello there.' }, isOfCard: true, others: 2 });
    use(both.article(0), 'Done');
    await vi.waitFor(() => theOne(both.article(0), 'button', 'Change Character’s Greeting'));
    use(both.article(0), 'Change Character’s Greeting');
    await vi.waitFor(() => theOne(both.article(0), 'button', 'Change in All Lines'));
    use(both.article(0), 'Change in This Line Only');
    await vi.waitFor(() => theOne(both.host, 'button', 'Undo'));
    expect(both.did).toContainEqual([
        'messages.finishEdit',
        { history: '1', of: { message: 'a' }, card: true, how: 'beside' },
    ]);
});

test('a note shows where it was set, and is taken back from there on, with Undo', async () => {
    const note = { text: 'It rains.' };
    const { did, article, host } = mount(LINE, { changes: [{ at: 'b', key: 'note:n', value: note }] });
    expect(buttons(article(0)).concat(buttons(article(2)))).not.toContain('Author’s Note: It rains.');
    use(article(1), 'Author’s Note: It rains.');
    use(article(1), 'Remove From Here');
    await vi.waitFor(() => theOne(host, 'button', 'Undo'));
    expect(did).toEqual([['chats.hold', { history: '1', at: 'b', unset: ['note:n'] }]]);
    use(host, 'Undo');
    await vi.waitFor(() =>
        expect(did.at(-1)).toEqual(['chats.hold', { history: '1', at: 'b', set: { 'note:n': note }, how: 'inPlace' }]),
    );
});

test('what a start holds shows only while it is open, and what applies is listed on request', async () => {
    const changes: Change[] = [
        { at: null, key: 'present:7', value: { order: 0 } },
        { at: null, key: 'note:n', value: { text: 'It rains.' } },
    ];
    const { article, host, page } = mount(LINE, { changes });
    expect(host.textContent).not.toMatch(/added|It rains/);
    page().open({ is: 'applying', at: 'c' });
    flush();
    use(document, 'Author’s Note: It rains.');
    flush();
    expect(buttons(article(0))).toContain('Author’s Note: It rains.');
    expect(buttons(article(0))).not.toContain('Mira added');
    use(article(0), 'Author’s Note: It rains.');
    flush();
    expect(buttons(article(0))).not.toContain('Author’s Note: It rains.');
    page().begin(null, 'note:new', { position: 'chat' });
    flush();
    expect(buttons(article(0))).toContain('New Author’s Note');
    use(article(0), 'New Author’s Note');
    flush();
    expect(buttons(article(0))).not.toContain('New Author’s Note');
});

test('keys the app does not know and notes without a text are never shown', () => {
    const held = (at: string | null): Change[] => [
        { at, key: 'variables', value: {} },
        { at, key: 'persona', value: 'user-default.png' },
        { at, key: 'stmt:value:unheard_of', value: { value: 1 } },
        { at, key: 'stmt:value:temp', value: { value: 2 } },
        { at, key: 'note:n', value: { position: 'chat' } },
    ];
    for (const at of [null, 'b']) {
        const { host, page } = mount(LINE, { changes: held(at) });
        page().open({ is: 'applying', at: 'c' });
        flush();
        expect(document.body.textContent).not.toMatch(/variables|user-default|unheard_of|New note/);
        expect(buttons(document)).toContain('Setting: Temperature: 2');
        expect(buttons(host.querySelector('[role=article]')!)).not.toContain('Setting: Temperature: 2');
        for (const cleanup of cleanups.splice(0)) cleanup();
    }
});

test('emptying a note shows where the note ends', () => {
    const { article, page } = mount(LINE, {
        changes: [
            { at: 'a', key: 'note:n', value: { text: 'It rains.' } },
            { at: 'b', key: 'note:n', value: { text: '' } },
        ],
    });
    expect(buttons(article(1))).toContain('Author’s Note removed: It rains.');
    page().open({ is: 'applying', at: 'c' });
    flush();
    expect(document.body.textContent).toContain('Nothing is set.');
});

test('people come, are muted and go at a state, with Undo', async () => {
    const changes: Change[] = [
        { at: null, key: 'present:7', value: { order: 0 } },
        { at: 'b', key: 'present:8', value: { order: 1 } },
    ];
    const { did, article, host } = mount(LINE, { changes });
    use(article(1), 'Oren added');
    press(theOne(article(1), 'switch', 'Muted'), 'Enter');
    const oren = { history: '1', at: 'b', character: '8' };
    await vi.waitFor(() => expect(did).toEqual([['chats.join', { ...oren, muted: true, place: 1 }]]));
    use(article(1), 'Remove From Here');
    await vi.waitFor(() => expect(did.at(-1)).toEqual(['chats.leave', oren]));
    await vi.waitFor(() => expect(host.textContent).toContain('Undo'));
    use(host, 'Undo');
    await vi.waitFor(() =>
        expect(did.at(-1)).toEqual(['chats.join', { ...oren, muted: false, place: 1, how: 'inPlace' }]),
    );
});

test('a slash command does what it names, or is held back until it is sent as written', async () => {
    const send = async (typed: string) => {
        const mounted = mount(LINE, { typed });
        await vi.waitFor(() => expect(mounted.page().box.text()).toBe(typed));
        use(mounted.host, 'Send');
        return {
            ...mounted,
            started: () => mounted.did.filter(([type]) => type === 'start').map(([, asked]) => asked),
        };
    };
    const known = await send('/regenerate');
    await vi.waitFor(() => expect(known.started()).toEqual([expect.objectContaining({ type: 'regenerate' })]));

    const held = await send('/setvar key=x 1');
    await vi.waitFor(() => expect(held.host.textContent).toContain('/setvar doesn’t work here'));
    expect(held.started()).toEqual([]);
    use(held.host, 'Send Anyway');
    await vi.waitFor(() => expect(held.started()).toHaveLength(1));

    const ordinary = await send('/shrugs and leaves');
    await vi.waitFor(() => expect(ordinary.started()).toHaveLength(1));
});

test('slash commands change who is there from the end on, by name', async () => {
    const present = [
        { id: '7', avatar: 'mira.png', name: data('Mira'), muted: false },
        { id: '8', avatar: 'oren.png', name: data('Oren'), muted: false },
    ];
    const changes = present.map(({ id }, order) => ({ at: null, key: `present:${id}`, value: { order } }));
    const at = { history: '1', at: 'c' };
    for (const [typed, action, payload] of [
        ['/member-remove oren', 'chats.leave', { ...at, character: '8' }],
        ['/member-disable Mira', 'chats.join', { ...at, character: '7', muted: true, place: 0 }],
        ['/member-up Oren', 'chats.join', { ...at, character: '8', muted: false, place: 0 }],
    ] as const) {
        const { host, page, did } = mount({ ...LINE, present }, { typed, changes });
        await vi.waitFor(() => expect(page().box.text()).toBe(typed));
        use(host, 'Send');
        await vi.waitFor(() => expect(did).toContainEqual([action, payload]));
    }
});

test('a picture of another site is fetched only when asked for, or where the line says so', async () => {
    const media = [{ type: 'image', url: 'https://pictures.test/a.png' }];
    const line = { ...LINE, end: [message('a', 'Look.', { extra: { media } }), ...LINE.end.slice(1)] };
    const { article, did } = mount(line);
    expect(article(0).querySelector('img[src*="pictures.test"]')).toBeNull();
    use(article(0), 'Allow External Media');
    await vi.waitFor(() =>
        expect(did).toEqual([['chats.hold', { history: '1', at: 'a', set: { outsideMedia: true } }]]),
    );
    use(article(0), 'Show media from pictures.test');
    await vi.waitFor(() => expect(article(0).querySelector('img[src*="pictures.test"]')).not.toBeNull());

    const shown = mount(line, { changes: [{ at: 'a', key: 'outsideMedia', value: true }] });
    expect(shown.article(0).querySelector('img[src*="pictures.test"]')).not.toBeNull();
});

test('what a failed action says shows at the message it was for', async () => {
    const { article, page } = mount(LINE);
    page().attempt(page().rows()[0]!.key, () => Promise.reject(text`It is gone.`));
    await vi.waitFor(() => expect(article(0).textContent).toContain('It is gone.'));
    expect(article(1).textContent).not.toContain('It is gone.');
});

test('what the model writes for the user is asked for like a reply, and says why it failed', async () => {
    const { host, page, did } = mount(LINE);
    page().attempt(null, page().writeForUser);
    await vi.waitFor(() => expect(did).toEqual([['start', { type: 'impersonate', history: '1', at: 'c' }]]));
    expect(host.textContent).not.toContain('Writing your message');

    const writing = mount(LINE, { replies: [running({ type: 'impersonate', text: null })] });
    expect(writing.host.textContent).toContain('Writing your message');
    expect(byRole(writing.host, 'article')).toHaveLength(3);

    const failed = mount(LINE, { replies: [running({ type: 'impersonate', error: data('No model') })] });
    expect(failed.host.textContent).toContain('Impersonation failed: No model');
    expect(failed.host.textContent).not.toContain('Writing your message');
    use(failed.host, 'Dismiss');
    await vi.waitFor(() => expect(failed.did).toEqual([['dismiss', 'r1']]));
});
