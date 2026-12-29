import { expect, test } from 'vite-plus/test';
import type { ActionContext } from '@st/server-ui';
import type { NameScope } from '@st/protocol/voice';
import { PRESETS_VIEW } from './protocol.ts';
import type { PresetsView } from './protocol.ts';
import { textsFeature } from './server.ts';

function stand() {
    let stored: PresetsView = { presets: [], lists: [] };
    const kept: { path: string; name: string }[] = [];
    const asked: NameScope[] = [];
    const feature = textsFeature({
        names: async (_context, scope) => {
            asked.push(scope);
            return { values: { '{{user}}': 'Ann' } };
        },
        count: async (_context, text) => ({ count: text.length, estimate: null }),
        recoveries: () => 0,
        async keepImage(_context, path, name) {
            kept.push({ path, name });
            return `/user/files/${name}`;
        },
        presets: {
            read: async () => structuredClone(stored),
            async write(_context, presets) {
                stored = presets;
            },
        },
    });
    const context = (upload: ActionContext['upload'] = null): ActionContext => ({
        user: { handle: 'u', directories: { root: '/u' } },
        session: 's',
        actsFor: 's',
        device: null,
        chat: null,
        upload,
    });
    return {
        kept,
        asked,
        act: (type: string, payload: unknown, upload?: ActionContext['upload']) =>
            feature.actions[type]!(context(upload), payload),
        read: async () => (await feature.views[PRESETS_VIEW]!(context())) as PresetsView,
    };
}

const preset = (name: string, find = name) => ({ name, find, flags: 'g', replace: '' });

test('presets are saved in turn, and a deleted one leaves the lists it is in', async () => {
    const { act, read } = stand();
    expect(await read()).toEqual({ presets: [], lists: [] });
    await Promise.all([act('texts.savePreset', preset('a')), act('texts.savePreset', preset('b'))]);
    const [a, b] = (await read()).presets;
    expect([a, b]).toMatchObject([preset('a'), preset('b')]);
    expect(a?.id).not.toBe(b?.id);

    const presetIds = [b?.id, a?.id, 'builtin:remove-italics'];
    expect(await act('texts.saveList', { name: 'both', presetIds })).toEqual({ changed: [PRESETS_VIEW] });
    expect((await read()).lists).toMatchObject([{ name: 'both', presetIds }]);
    await act('texts.deletePreset', { id: b?.id });
    expect(await read()).toMatchObject({ presets: [{ id: a?.id }], lists: [{ presetIds: presetIds.slice(1) }] });
    await act('texts.deleteList', { id: (await read()).lists[0]?.id });
    expect((await read()).lists).toEqual([]);
});

test('a search that isn’t a regular expression is refused', async () => {
    const { act, read } = stand();
    expect(await act('texts.savePreset', preset('x', '('))).toHaveProperty('rejected');
    expect(await act('texts.savePreset', { ...preset('x'), flags: 'gg' })).toHaveProperty('rejected');
    expect((await read()).presets).toEqual([]);
});

test('an image is kept under a name of its own', async () => {
    const { act, kept } = stand();
    const upload = { path: '/tmp/1', name: '../my cat.PNG' } as ActionContext['upload'];
    const answer = await act('texts.image', {}, upload);
    expect(kept).toEqual([{ path: '/tmp/1', name: expect.stringMatching(/^[\da-f-]{36}\.PNG$/) as string }]);
    expect(answer).toEqual({ changed: [], outcome: `/user/files/${kept[0]?.name}` });
    expect(await act('texts.image', {})).toHaveProperty('rejected');
});

test('names are asked for where the text is', async () => {
    const { act, asked } = stand();
    const scope: NameScope = { character: '7', speaker: null, persona: null, user: null };
    expect(await act('texts.namesOf', scope)).toEqual({ changed: [], outcome: { values: { '{{user}}': 'Ann' } } });
    expect(asked).toEqual([scope]);
});
