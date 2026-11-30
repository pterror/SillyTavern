import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/request-headers.js', () => ({ getRequestHeaders: () => ({}) }));

/** @type {typeof import('../public/scripts/macro-values.js')} */
let values;
/** @type {{ body: any, respond: (values: (string | null)[], about?: object) => void, fail: (status: number) => void }[]} */
let fetches = [];
let heard = 0;

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeAll(async () => {
    globalThis.fetch = /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => {
        const body = JSON.parse(init.body);
        /** @type {{ values?: (string | null)[], about?: object, status?: number }} */
        const reply = await new Promise(resolve => fetches.push({ body, respond: (values, about = {}) => resolve({ values, about }), fail: status => resolve({ status }) }));
        if (reply.status === 0) throw new TypeError('Failed to fetch');
        if (reply.status) return { ok: false, status: reply.status, statusText: 'Error', headers: { get: () => null }, json: async () => ({ error: true }) };
        return { ok: true, headers: { get: () => null }, json: async () => ({ values: reply.values, about: reply.about }) };
    });
    values = await import('../public/scripts/macro-values.js');
    values.onMacroValuesChanged(() => heard++);
});

beforeEach(async () => {
    values.replaceMacroValues(undefined);
    await settle();
    fetches = [];
    heard = 0;
});

const ada = { avatar_url: 'Ada.png' };

describe('MacroValues', () => {
    test('keeps values and retries on the next render after a failed request', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const view = new values.MacroValues(() => ada);
        expect(view.read('{{user}}')).toBeUndefined();
        await settle();
        fetches[0].fail(500);
        await settle();
        expect(view.get('{{user}}')).toBeUndefined();
        expect(heard).toBe(0);
        expect(view.read('{{user}}')).toBeUndefined();
        await settle();
        expect(fetches).toHaveLength(2);
        fetches[1].fail(0);
        await settle();
        expect(view.get('{{user}}')).toBeUndefined();
        view.read('{{user}}');
        await settle();
        fetches[2].respond(['Me']);
        await settle();
        expect(view.get('{{user}}')).toBe('Me');

        const version = view.version();
        const refreshed = view.refresh(['{{user}}']);
        await settle();
        fetches[3].fail(503);
        expect(await refreshed).toBe(false);
        expect(view.get('{{user}}')).toBe('Me');
        expect(view.version()).toBe(version);
    });

    test('shares values across views of one character and speaker', () => {
        values.takeMacroValues(ada, [{ speaker: null, values: { '{{user}}': 'Me' } }, { speaker: 'Ada', values: { '{{char}}': 'Ada' } }]);
        const person = new values.MacroValues(() => ({ ...ada, at: 'n1' }));
        const elsewhere = new values.MacroValues(() => ({ ...ada, at: 'n2' }));
        const speaker = new values.MacroValues(() => ({ ...ada, name2: 'Ada' }));
        expect(person.get('{{user}}')).toBe('Me');
        expect(elsewhere.get('{{user}}')).toBe('Me');
        expect(speaker.get('{{user}}')).toBeUndefined();
        expect(speaker.get('{{char}}')).toBe('Ada');
        expect(new values.MacroValues(() => ({ group_id: 'g' })).get('{{user}}')).toBeUndefined();
    });

    test('scopes values by persona', async () => {
        values.takeMacroValues(ada, [{ speaker: null, values: { '{{user}}': 'Me' } }, { speaker: null, persona: 'sam.png', values: { '{{user}}': 'Sam' } }]);
        const now = new values.MacroValues(() => ada);
        const sam = new values.MacroValues(() => ({ ...ada, persona: 'sam.png' }));
        expect([now.get('{{user}}'), sam.get('{{user}}')]).toEqual(['Me', 'Sam']);
        expect(values.cachedMacroSources()).toEqual([
            { avatar_url: 'Ada.png', speaker: null, sources: ['{{user}}'] },
            { avatar_url: 'Ada.png', speaker: null, persona: 'sam.png', sources: ['{{user}}'] },
        ]);
        expect(values.cachedPersonMacroSources()).toEqual(['{{user}}']);
        expect(sam.read('{{char}}')).toBeUndefined();
        await settle();
        expect(fetches[0].body).toMatchObject({ avatar_url: 'Ada.png', persona: 'sam.png', macros: ['{{char}}'] });
        fetches[0].respond(['Ada'], { char: 'Notes.' });
        await settle();
        expect(sam.about('char')).toBe('Notes.');
        await settle();
        values.replaceMacroValues([{ ...ada, speaker: null, persona: 'sam.png', values: { '{{user}}': 'Samuel' } }]);
        expect([now.get('{{user}}'), sam.get('{{user}}')]).toEqual([undefined, 'Samuel']);
    });

    test('batches missing values into one request', async () => {
        const view = new values.MacroValues(() => ({ ...ada, at: 'n1', name2: 'Ada' }));
        expect(view.read('{{user}}')).toBeUndefined();
        expect(view.read('{{char}}')).toBeUndefined();
        expect(view.read('{{user}}')).toBeUndefined();
        await settle();
        expect(fetches.map(each => each.body.macros)).toEqual([['{{user}}', '{{char}}']]);
        expect(fetches[0].body).toMatchObject({ avatar_url: 'Ada.png', at: 'n1', name2: 'Ada' });
        const version = view.version();
        fetches[0].respond(['Me', 'Ada'], { user: 'Me is tall.', char: '' });
        await settle();
        expect([view.get('{{user}}'), view.get('{{char}}'), view.about('user')]).toEqual(['Me', 'Ada', 'Me is tall.']);
        expect(view.version()).toBeGreaterThan(version);
        expect(heard).toBe(1);
    });

    test('replaces all cached values and drops missing ones', async () => {
        values.takeMacroValues(ada, [{ speaker: null, values: { '{{user}}': 'Me' } }, { speaker: 'Ada', values: { '{{user}}': 'Me', '{{time}}': 'noon' } }]);
        values.takeScopeMacroValues({ avatar_url: 'Bo.png' }, { '{{user}}': 'Me' }, { user: 'About me.' });
        expect(values.cachedMacroSources()).toEqual([
            { avatar_url: 'Ada.png', speaker: null, sources: ['{{user}}'] },
            { avatar_url: 'Ada.png', speaker: 'Ada', sources: ['{{user}}', '{{time}}'] },
            { avatar_url: 'Bo.png', speaker: null, sources: ['{{user}}'] },
        ]);
        const person = new values.MacroValues(() => ada);
        const speaker = new values.MacroValues(() => ({ ...ada, name2: 'Ada' }));
        const other = new values.MacroValues(() => ({ avatar_url: 'Bo.png' }));
        const [personWas, speakerWas] = [person.version(), speaker.version()];
        values.replaceMacroValues([{ ...ada, speaker: null, values: { '{{user}}': 'Me' } }, { ...ada, speaker: 'Ada', values: { '{{user}}': 'You', '{{time}}': 'noon' } }]);
        expect(person.version()).toBe(personWas);
        expect(speaker.version()).toBeGreaterThan(speakerWas);
        expect(speaker.get('{{user}}')).toBe('You');
        expect(other.get('{{user}}')).toBeUndefined();
        expect(other.about('user')).toBeUndefined();
    });

    test('discards a response that predates a replace', async () => {
        const view = new values.MacroValues(() => ada);
        expect(view.read('{{user}}')).toBeUndefined();
        await settle();
        const renderedWith = view.version();
        values.replaceMacroValues([{ ...ada, speaker: null, values: {} }]);
        await settle();
        expect(heard).toBe(1);
        expect(view.version()).not.toBe(renderedWith);
        fetches[0].respond(['Stale']);
        await settle();
        expect(view.get('{{user}}')).toBeUndefined();
        expect(view.read('{{user}}')).toBeUndefined();
        await settle();
        expect(fetches).toHaveLength(2);
        fetches[1].respond(['Fresh']);
        await settle();
        expect(view.get('{{user}}')).toBe('Fresh');
    });

    test('refreshes only the cached macros of the edited text', async () => {
        values.takeMacroValues(ada, [{ speaker: null, values: { '{{user}}': 'Me', '{{description}}': 'Tall' } }]);
        const view = new values.MacroValues(() => ada);
        const refreshed = view.refresh(['{{user}}', '{{unheld}}']);
        await settle();
        expect(fetches.map(each => each.body.macros)).toEqual([['{{user}}']]);
        fetches[0].respond(['You']);
        expect(await refreshed).toBe(true);
        expect([view.get('{{user}}'), view.get('{{description}}')]).toEqual(['You', 'Tall']);
    });
});
