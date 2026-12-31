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
import { RECOVERIES_VIEW } from '@st/protocol';
import { data } from '@st/protocol/test-data';
import { text, textString } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import {
    CARD_VIEW,
    COUNTED_FIELDS,
    EDITS_VIEW,
    GREETINGS_VIEW,
    IMAGE_VIEW,
    NEW_CHARACTER,
    TAB_VIEW,
    TEXT_FIELDS,
} from '../../protocol.ts';
import type { Card, CardView, CountedField, Counts, EditsView, GreetingsView, TabView } from '../../protocol.ts';
import { CharacterEditor } from '../CharacterEditor.tsx';
import type { Ports } from '../ports.ts';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const CARD: Card = {
    character: '7',
    picture: { images: [{ url: '/rogue.png', still: null }], collage: false },
    name: data('Rogue'),
    fav: false,
    lorebook: null,
    extraBooks: [],
    hasSource: false,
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
    const [tabView] = createSignal<TabView>({ tab: fieldTab });
    const [counted, setCounted] = createSignal<Counts>({ counts: null, contextSize: 8192 });
    const asked: (() => void)[] = [];
    const [recoveries, setRecoveries] = createSignal<number | undefined>(undefined);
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
        [TAB_VIEW]: tabView,
        [RECOVERIES_VIEW]: recoveries,
    };
    const sent: [string, unknown][] = [];
    const waiting: (() => void)[] = [];
    const release = () => waiting.shift()?.();
    const client = {
        send: (type: string, payload: unknown) => {
            if (type === 'characterEditor.counts')
                return new Promise((done) => asked.push(() => done({ ok: true, outcome: counted() })));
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
        linkLorebook: vi.fn(async () => {}),
    };
    const begin = vi.fn(async () => null);
    const showGreeting = vi.fn(async () => null);
    const ports = {
        openGreetings: vi.fn(),
        showGreeting,
        openUsageStats: async () => null,
        showPicture() {},
        openLast: async () => null,
        openHistory: async () => null,
        lorebooks: () => [
            { id: '20', name: data('Hall') },
            { id: '21', name: data('Hall') },
        ],
        begin,
        animated: () => true,
        actions,
    } as unknown as Ports;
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
                                ports,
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
    return {
        host,
        sent,
        actions,
        begin,
        showGreeting,
        setEdits,
        release,
        setCardView,
        setCounted,
        answerCounts,
        asked,
        setRecoveries,
    };
}

test('counts are asked for again once a server that failed is ready', async () => {
    const { asked, answerCounts, setRecoveries } = mount();
    expect(asked).toHaveLength(1);
    answerCounts();
    await settle();
    setRecoveries(0);
    await settle();
    expect(asked).toHaveLength(0);
    setRecoveries(1);
    await settle();
    expect(asked).toHaveLength(1);
});

test('a tab editing no character says so', () => {
    const { host } = mount(null);
    expect(host.textContent).toContain('No character selected.');
});

test('the page is titled by the name, and its picture, name and favorite are named controls', async () => {
    const { host, actions } = mount();
    expect(theOne(host, 'heading', 'Rogue')).toBeDefined();
    expect(theOne(host, 'button', 'Image')).toBeDefined();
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

test('a field with text is read until Edit', async () => {
    const { host } = mount({ ...CARD, text: { ...CARD.text, description: 'A thief.' } });
    await vi.waitFor(() => expect(host.textContent).toContain('A thief.'));
    expect(byRole(host, 'textbox', 'Description')).toHaveLength(0);
    press(theOne(host, 'button', 'Edit'), 'Enter');
    await vi.waitFor(() => theOne(host, 'textbox', 'Description'));
    expect((theOne(host, 'textbox', 'Description') as HTMLTextAreaElement).value).toBe('A thief.');
});

test('the greeting shown is read', async () => {
    const { host } = mount(CARD, 'greeting');
    await vi.waitFor(() => expect(host.textContent).toContain('Hello.'));
    expect(byRole(host, 'textbox', 'Greeting')).toHaveLength(0);
});

test('Show in Tab asks for the greeting shown, by id', async () => {
    const { host, showGreeting } = mount(CARD, 'greeting');
    await vi.waitFor(() => theOne(host, 'button', 'Show in Tab'));
    press(theOne(host, 'button', 'Show in Tab'), 'Enter');
    await vi.waitFor(() => expect(showGreeting).toHaveBeenCalledWith('7', 0));
});

test('the tab of a field is dimmed while the field is empty', () => {
    const { host, setCardView } = mount({ ...CARD, text: { ...CARD.text, scenario: 'A dock.' } });
    const dimmed = () =>
        byRole(host, 'tab')
            .filter((tab) => tab.querySelector('[data-empty]') !== null)
            .map(nameOf);
    expect(dimmed()).toContain('Description');
    expect(dimmed()).not.toContain('Scenario');
    expect(dimmed()).not.toContain('Greetings');
    setCardView({ card: { ...CARD, text: { ...CARD.text, description: 'A' } } });
    flush();
    expect(dimmed()).not.toContain('Description');
    expect(dimmed()).toContain('Scenario');
});

test('a field keeps its editor, and what is typed in it, when its token count first shows', async () => {
    const { host, setCardView, setCounted, answerCounts } = mount();
    const field = (await vi.waitFor(() => theOne(host, 'textbox', 'Description'))) as HTMLTextAreaElement;
    // Typing is in a field that has focus, which begins its edit; one with text that isn't edited is read.
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    field.value = 'A';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    // The write is stored and the card shows it; typing goes on while the recount is out.
    setCardView({ card: { ...CARD, text: { ...CARD.text, description: 'A' } } });
    flush();
    await settle();
    field.value = 'A thief.';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const none = Object.fromEntries(COUNTED_FIELDS.map((each) => [each, 0])) as Record<CountedField, number>;
    setCounted({ counts: { fields: { ...none, description: 2 }, greetings: [0] }, contextSize: 8192 });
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
    press(theOne(host, 'button', 'Advanced Definitions'), 'Enter');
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
    press(theOne(host, 'button', 'Advanced Definitions'), 'Enter');
    const slider = await vi.waitFor(() => theOne(host, 'slider', 'Talkativeness'));
    press(slider, 'ArrowRight');
    await vi.waitFor(() =>
        expect(host.querySelector('[data-part=error]')?.textContent).toBe('Not saved: it was changed elsewhere.'),
    );
    expect(slider.getAttribute('aria-valuenow')).toBe('0.5');
});

test('creator and version show their labels', async () => {
    const { host } = mount();
    press(theOne(host, 'button', 'Advanced Definitions'), 'Enter');
    await vi.waitFor(() => theOne(host, 'slider', 'Talkativeness'));
    const labels = [...host.querySelectorAll('[data-kit=field] > [data-part=label]')].map((label) => label.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Created by', 'Character Version']));
});

test('a field tab chosen is shown at once and stored', async () => {
    const { host, sent } = mount(CARD, 'description', {}, ['characterEditor.showTab']);
    const isShown = (label: string) => theOne(host, 'tab', label).getAttribute('aria-selected') === 'true';
    await vi.waitFor(() => expect(isShown('Description')).toBe(true));
    press(theOne(host, 'tab', 'Description'), 'ArrowRight');
    await vi.waitFor(() => expect(isShown('Greetings')).toBe(true));
    expect(sent).toContainEqual(['characterEditor.showTab', { tab: 'greeting' }]);
});

test('creating asks the server, starts with the character, and says what of it is gone', async () => {
    const { host, sent, begin } = mount(
        {
            ...CARD,
            character: NEW_CHARACTER,
            picture: null,
            new: { world: null, extraBooks: [], tags: [], tagUses: {}, crop: null },
        },
        'description',
        { 'characterEditor.create': { character: '8', missing: { tags: 0, lorebooks: [] } } },
    );
    press(theOne(host, 'button', 'Create'), 'Enter');
    await vi.waitFor(() => expect(begin).toHaveBeenCalledWith('8'));
    expect(sent).toContainEqual(['characterEditor.create', {}]);
});
