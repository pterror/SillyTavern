import { beforeAll, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/request-headers.js', () => ({ getRequestHeaders: () => ({}) }));
jest.unstable_mockModule('../public/scripts/macro-values.js', () => ({ takeMacroValues: () => {} }));
jest.unstable_mockModule('../public/scripts/chat-links.js', () => ({ takeChatLinks: () => {} }));

/** @type {typeof import('../public/scripts/near-siblings.js')} */
let near;
/** @type {typeof import('../public/scripts/sibling-places.js')} */
let places;
/** @type {typeof import('../public/scripts/chat-state.js')} */
let state;

beforeAll(async () => {
    near = await import('../public/scripts/near-siblings.js');
    places = await import('../public/scripts/sibling-places.js');
    state = await import('../public/scripts/chat-state.js');
});

const owner = { avatar_url: 'ivy.png' };
const id = (/** @type {string} */ name) => `0190a1b2-0000-7000-8000-0000000000${name}`;
/** @returns {Record<string, any>} a message as the server sends it */
const sent = (/** @type {string} */ name, /** @type {number} */ index, /** @type {number} */ count) => ({ mes: name, node_id: id(name), sibling_index: index, sibling_count: count });
const replies = ['b1', 'b2', 'b3', 'b4'].map((name, i) => sent(name, i, 4));

/**
 * Answers each read with `answer(body)` once `release` is called for it
 * @param {(body: any) => any} answer
 */
function server(answer) {
    /** @type {{ body: any, release: () => void }[]} */
    const reads = [];
    globalThis.fetch = /** @type {any} */ (jest.fn((/** @type {string} */ _url, /** @type {any} */ init) => new Promise(resolve => {
        const body = JSON.parse(init.body);
        reads.push({ body, release: () => resolve(/** @type {any} */ ({ ok: true, json: async () => answer(body) })) });
    })));
    return reads;
}

/** @param {Record<string, any>[]} line as the server sends it */
const show = line => state.chat.splice(0, state.chat.length, ...line.map(m => places.takeSiblingPlace(structuredClone(m))));

describe('the siblings the page holds', () => {
    test('a move two siblings on shows the sibling at once, and the line under it once it is read', async () => {
        const reads = server(body => ({
            ok: true,
            near: body.of.map(() => ({ siblings: replies, before: [replies[0], sent('u2', 0, 1)], after: [replies[2], sent('u3', 0, 1)] })),
            lines: body.lines.map((/** @type {any} */ name) => (name.node_id === id('b4') ? [replies[3], sent('u4', 0, 1)] : null)),
        }));
        show([sent('aa', 0, 1), sent('u1', 0, 1), replies[1]]);
        const held = near.holdNearSiblings(owner);
        expect(reads.map(r => r.body.of)).toEqual([[{ node_id: id('b2') }]]);
        reads[0].release();
        await held;

        expect(near.nearSibling(owner, state.chat[2], 'after')?.line?.map(m => m.mes)).toEqual(['b3', 'u3']);
        near.keepNearSibling(owner, [replies[1], sent('u9', 0, 1)]);
        show([sent('aa', 0, 1), sent('u1', 0, 1), replies[2], sent('u3', 0, 1)]);

        const next = near.nearSibling(owner, state.chat[2], 'after');
        expect(next?.sibling.mes).toBe('b4');
        expect(next?.line).toBeNull();
        expect(near.nearSibling(owner, state.chat[2], 'before')?.line?.map(m => m.mes)).toEqual(['b2', 'u9']);
        expect(near.heldSibling(owner, state.chat[2], { node_id: id('b1') })?.sibling.mes).toBe('b1');

        const reading = near.holdNearSiblings(owner);
        expect(reads[1].body).toMatchObject({ of: [], lines: [{ node_id: id('b4') }] });
        const arriving = near.lineArriving(owner, /** @type {any} */ (next).sibling);
        expect(reads).toHaveLength(2);
        reads[1].release();
        await reading;
        expect((await arriving)?.map(m => m.mes)).toEqual(['b4', 'u4']);
        expect(near.nearSibling(owner, state.chat[2], 'after')?.line?.map(m => m.mes)).toEqual(['b4', 'u4']);
    });

    test('siblings held at another place are not taken for the message\'s', async () => {
        const reads = server(() => ({ ok: true, near: [{ siblings: replies, before: null, after: null }], lines: [] }));
        near.forgetNearSiblings(owner);
        show([sent('aa', 0, 1), sent('u1', 0, 1), replies[1]]);
        const held = near.holdNearSiblings(owner);
        reads[0].release();
        await held;
        show([sent('aa', 0, 1), sent('u1', 0, 1), sent('b2', 1, 5)]);
        expect(near.nearSibling(owner, state.chat[2], 'after')).toBeUndefined();
    });
});
