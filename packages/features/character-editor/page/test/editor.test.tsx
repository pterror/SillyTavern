import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { Note } from '@st/kit';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, nameOf, press, settle, theOne } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { createCommands } from '@st/page/commands';
import { TabProvider, UiProvider } from '@st/page/context';
import { createFocusActions } from '@st/page/focus-actions';
import { createNotices } from '@st/page/notices';
import { data } from '@st/protocol/test-data';
import { text, textString } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { CARD_VIEW, EDITS_VIEW, GREETINGS_VIEW, IMAGE_VIEW, TEXT_FIELDS } from '../../protocol.ts';
import type { Card, CardView, EditsView, GreetingsView } from '../../protocol.ts';
import { CharacterEditor } from '../CharacterEditor.tsx';
import type { OldPage } from '../ports.ts';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const CARD: Card = {
    character: '7',
    avatar: 'rogue.png',
    name: data('Rogue'),
    fav: false,
    lorebook: null,
    text: Object.fromEntries(TEXT_FIELDS.map((field) => [field, ''])) as Card['text'],
    values: { depth_prompt_depth: 4, depth_prompt_role: 'system', talkativeness: 0.5 },
    new: null,
};

// `outcomes`: the outcome the server answers an action type with, in place of the write as stored. `held`: action
// types answered only as `release` is called, one per call, in the order sent.
function mount(
    card: Card | null = CARD,
    fieldTab = 'description',
    outcomes: Record<string, unknown> = {},
    held: readonly string[] = [],
) {
    const [cardView, setCardView] = createSignal<CardView>({ card });
    const [counted, setCounted] = createSignal<number[] | null>(null);
    const asked: (() => void)[] = [];
    const [edits, setEdits] = createSignal<EditsView>({ includes: {}, undo: [], redo: [], typedName: null });
    const [greetings] = createSignal<GreetingsView>({
        greetings: {
            character: '7',
            list: [
                { id: 0, text: 'Hello.', hash: 1 },
                { id: 1, text: 'Hi.', hash: 2 },
            ],
            defaultId: 0,
        },
        shown: null,
    });
    const views: Record<string, () => unknown> = {
        [CARD_VIEW]: cardView,
        [EDITS_VIEW]: edits,
        [GREETINGS_VIEW]: greetings,
        [IMAGE_VIEW]: () => ({ image: null }),
    };
    const sent: [string, unknown][] = [];
    const waiting: (() => void)[] = [];
    const release = () => waiting.shift()?.();
    const client = {
        send: (type: string, payload: unknown) => {
            sent.push([type, payload]);
            const written = payload as { text?: string };
            const outcome = type in outcomes ? outcomes[type] : { stored: written.text ?? '' };
            const result = { ok: true as const, outcome };
            if (!held.includes(type)) return Promise.resolve(result);
            return new Promise((resolve) => waiting.push(() => resolve(result)));
        },
        view: <T,>(name: string) => (views[name] ?? (() => undefined)) as () => T | undefined,
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 1,
    } as unknown as Client;
    const actions = {
        favorite: vi.fn(async () => {}),
        rename: vi.fn(async () => {}),
        hasSource: async () => false,
        picture: () => ({ images: [{ url: '/thumbnail?file=rogue.png', still: null }], collage: false }),
        worldNames: () => [data('Hall')],
        extraBooks: () => [],
    };
    const old = {
        fieldTab: () => ({ get: () => fieldTab, set: () => {}, watch: () => () => {}, refresh: async () => {} }),
        openGreetings: vi.fn(),
        openUsageStats: async () => null,
        openHistory: async () => null,
        hold: () => () => {},
        cardCounts: () => new Promise((done) => asked.push(() => done(counted()))),
        contextSize: () => 8192,
        animated: () => true,
        actions,
        newCharacter: {},
    } as unknown as OldPage;
    const t = (said: string | Text) => (typeof said === 'string' ? said : textString(said));
    const commands = createCommands();
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <UiProvider
                    value={{
                        client,
                        commands,
                        focusActions: createFocusActions(commands, t),
                        notices: createNotices().notices,
                        t,
                    }}
                >
                    <TabProvider
                        value={{
                            id: 'character',
                            session: () => 's',
                            client,
                            active: () => true,
                            openPage: async () => ({ error: 'no tabs' }),
                        }}
                    >
                        {toElement(
                            viewOf(CharacterEditor, {
                                old,
                                tags: {
                                    of: () => viewOf(Note, { text: text`Tags` }),
                                    new: () => viewOf(Note, { text: text`Tags` }),
                                },
                            }),
                        )}
                    </TabProvider>
                </UiProvider>
            </KitProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const answerCounts = () => {
        for (const answer of asked.splice(0)) answer();
    };
    return { host, sent, actions, setEdits, release, setCardView, setCounted, answerCounts };
}

test('a tab editing no character says so', () => {
    const { host } = mount(null);
    expect(host.textContent).toContain('This tab edits no character.');
});

test('the page is titled by the name, and its picture, name and favorite are named controls', async () => {
    const { host, actions } = mount();
    expect(theOne(host, 'heading', 'Rogue')).toBeDefined();
    expect(theOne(host, 'img', 'Image')).toBeDefined();
    expect((theOne(host, 'textbox', 'Name') as HTMLInputElement).value).toBe('Rogue');
    press(theOne(host, 'button', 'Favorite'), 'Enter');
    await vi.waitFor(() => expect(actions.favorite).toHaveBeenCalledWith('7', true));
});

test('the field tabs open on the stored tab, and what is typed in a field is written as typed', async () => {
    const { host, sent } = mount();
    const tabs = byRole(host, 'tab');
    expect(tabs.map(nameOf)).toContain('Description');
    await vi.waitFor(() => expect(theOne(host, 'tab', 'Description').getAttribute('aria-selected')).toBe('true'));
    const field = theOne(host, 'textbox', 'Description') as HTMLTextAreaElement;
    field.value = 'A thief.';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await vi.waitFor(() =>
        expect(sent).toContainEqual([
            'characterEditor.write',
            expect.objectContaining({ field: 'description', text: 'A thief.' }),
        ]),
    );
});

test('a field keeps its editor, and what is typed in it, when its token count first shows', async () => {
    const { host, setCardView, setCounted, answerCounts } = mount();
    const field = (await vi.waitFor(() => theOne(host, 'textbox', 'Description'))) as HTMLTextAreaElement;
    field.value = 'A';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    // The write is stored and the card shows it; typing goes on while the recount is out.
    setCardView({ card: { ...CARD, text: { ...CARD.text, description: 'A' } } });
    flush();
    await settle();
    field.value = 'A thief.';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    setCounted([1, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    flush();
    answerCounts();
    await vi.waitFor(() => expect(host.textContent).toContain('~2 tokens'));
    expect(theOne(host, 'textbox', 'Description')).toBe(field);
    expect(field.value).toBe('A thief.');
});

test('Undo acts on the field last focused', async () => {
    const { host, sent, setEdits } = mount();
    await vi.waitFor(() => theOne(host, 'textbox', 'Description'));
    theOne(host, 'textbox', 'Description').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    setEdits({ includes: {}, undo: ['description'], redo: [], typedName: null });
    flush();
    const undo = theOne(host, 'button', 'Undo') as HTMLButtonElement;
    await vi.waitFor(() => expect(undo.disabled).toBe(false));
    press(undo, 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['characterEditor.undo', { field: 'description' }]));
});

test('Undo while a field is still being written is sent once the writes are answered', async () => {
    const { host, sent, setEdits, release } = mount(CARD, 'description', {}, ['characterEditor.write']);
    const field = (await vi.waitFor(() => theOne(host, 'textbox', 'Description'))) as HTMLTextAreaElement;
    const type = (value: string) => {
        field.value = value;
        field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    };
    const types = () => sent.map(([type]) => type);
    type('A');
    await vi.waitFor(() => expect(types()).toEqual(['characterEditor.write']));
    type('A bard.');
    setEdits({ includes: {}, undo: ['description'], redo: [], typedName: null });
    flush();
    const undo = theOne(host, 'button', 'Undo') as HTMLButtonElement;
    await vi.waitFor(() => expect(undo.disabled).toBe(false));
    press(undo, 'Enter');
    await settle();
    expect(types()).toEqual(['characterEditor.write']);
    release();
    await vi.waitFor(() => expect(types()).toEqual(['characterEditor.write', 'characterEditor.write']));
    expect(sent[1]![1]).toMatchObject({ text: 'A bard.' });
    await settle();
    expect(types()).toHaveLength(2);
    release();
    await vi.waitFor(() =>
        expect(types()).toEqual(['characterEditor.write', 'characterEditor.write', 'characterEditor.undo']),
    );
});

test('deleting a greeting asks first, then deletes it', async () => {
    const { host, sent } = mount(CARD, 'greeting');
    await vi.waitFor(() => theOne(host, 'button', 'Delete greeting'));
    press(theOne(host, 'button', 'Delete greeting'), 'Enter');
    await settle();
    const dialog = await vi.waitFor(() => theOne(document.body, 'dialog', 'Delete greeting'));
    expect(dialog.textContent).toContain('Are you sure you want to delete the default greeting?');
    press(theOne(dialog, 'button', 'Delete'), 'Enter');
    await vi.waitFor(() => expect(sent).toContainEqual(['characterEditor.greeting', { op: 'delete', id: 0, hash: 1 }]));
});

test('values set in a row are each based on the one set before, until the card shows them', async () => {
    const { host, sent } = mount();
    press(theOne(host, 'button', 'Creator, version and talkativeness'), 'Enter');
    const slider = await vi.waitFor(() => theOne(host, 'slider', 'Talkativeness'));
    press(slider, 'ArrowRight');
    press(slider, 'ArrowRight');
    await vi.waitFor(() =>
        expect(sent.filter(([type]) => type === 'characterEditor.set').map(([, payload]) => payload)).toEqual([
            { field: 'talkativeness', value: 0.55, base: 0.5 },
            { field: 'talkativeness', value: 0.6, base: 0.55 },
        ]),
    );
});

test('a value refused as changed elsewhere says so at its control and shows the stored value again', async () => {
    const { host } = mount(CARD, 'description', { 'characterEditor.set': { stale: 0.9 } });
    press(theOne(host, 'button', 'Creator, version and talkativeness'), 'Enter');
    const slider = await vi.waitFor(() => theOne(host, 'slider', 'Talkativeness'));
    press(slider, 'ArrowRight');
    await vi.waitFor(() =>
        expect(host.querySelector('[data-part=error]')?.textContent).toBe('Not saved: it was changed elsewhere.'),
    );
    expect(slider.getAttribute('aria-valuenow')).toBe('0.5');
});

test('creator and version show their labels', async () => {
    const { host } = mount();
    press(theOne(host, 'button', 'Creator, version and talkativeness'), 'Enter');
    await vi.waitFor(() => theOne(host, 'slider', 'Talkativeness'));
    const labels = [...host.querySelectorAll('[data-kit=field] > [data-part=label]')].map((label) => label.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Created by', 'Character Version']));
});
