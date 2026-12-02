import assert from 'node:assert/strict';
import { test } from 'node:test';

const { countForPage, countingWith, MESSAGE_COUNTS_EVENT } = await import('./message-count-service.js');
const { createStoredCounter } = await import('./token-count-store.js');
const { resolveTokenizer, tokenizerIdentity, estimateTokenCount, tokenizers } = await import('./tokenizer-resolve.js');
const { countChatCompletionMessages } = await import('./endpoints/tokenizers.js');
const { getStringHash } = await import('../public/scripts/hash-utils.js');

const directories = /** @type {import('./users.js').UserDirectoryList} */ ({});

function fakeStore() {
    /** @type {any[][]} */
    const pushed = [];
    /** @type {(() => void) | null} */
    let onPush = null;
    const store = /** @type {any} */ ({
        events: {
            emit: (/** @type {string} */ name, /** @type {any[]} */ counts) => {
                assert.equal(name, MESSAGE_COUNTS_EVENT);
                pushed.push(counts);
                onPush?.();
            },
        },
    });
    const nextPush = () => new Promise(resolve => { onPush = () => resolve(undefined); });
    return { store, pushed, nextPush };
}

/**
 * @param {import('./tokenizer-resolve.js').ResolvedTokenizer} resolved
 * @param {string} api
 * @param {import('./tokenizer-resolve.js').EncodeWithTokenizerTypeOptions} [encodeOptions]
 */
async function countingOf(resolved, api, encodeOptions = {}) {
    const identity = await tokenizerIdentity(resolved);
    const counter = createStoredCounter({ resolved, identity, directories, encodeOptions });
    let writes = 0;
    const counting = countingWith(counter, api, 'test-key', async () => { writes++; });
    return { counting, counter, writes: () => writes };
}

const messages = () => [
    { node_id: 'a', mes: 'The first message, a few words long.', extra: {} },
    { node_id: 'b', mes: 'Second.', extra: { token_count_waiting: 'stale' } },
];

test('the estimate is counted in place', async () => {
    const resolved = await resolveTokenizer({ api: 'textgenerationwebui', tokenizerSetting: tokenizers.NONE });
    assert.equal(resolved.countedInPlace, true);
    const unknown = await resolveTokenizer({ api: 'koboldhorde', hordeModels: [] });
    assert.equal(unknown.countedInPlace, true, 'an unknown model\'s estimate too');

    for (const api of ['textgenerationwebui', 'openai']) {
        const { counting, counter, writes } = await countingOf(resolved, api);
        const { store, pushed } = fakeStore();
        const page = messages();
        const records = await countForPage(store, counting, { messages: page });

        const countOf = (/** @type {string} */ text) => (api === 'openai'
            ? countChatCompletionMessages(resolved, [{ content: text }])
            : Promise.resolve(estimateTokenCount(text)));
        for (const message of page) {
            const count = await countOf(message.mes);
            const hash = getStringHash(message.mes);
            assert.deepEqual(records[message.node_id], { count, hash, key: 'test-key' }, `${api}: answered with its count`);
            assert.deepEqual(message.extra, { token_count: count, token_count_hash: hash, token_count_key: 'test-key' }, `${api}: never waiting`);
        }
        await new Promise(resolve => setTimeout(resolve, 250));
        assert.deepEqual(pushed, [], `${api}: nothing pushed`);
        assert.deepEqual(counter.pending, { counts: [], ids: [] }, `${api}: nothing stored`);
        assert.equal(writes(), 1);
    }
});

test('a tokenizer counted in place is never stored, even when given an identity', async () => {
    const resolved = await resolveTokenizer({ api: 'textgenerationwebui', tokenizerSetting: tokenizers.NONE });
    const counter = createStoredCounter({ resolved, identity: 'given-anyway', directories });
    assert.equal(await counter.knownText('Some text'), estimateTokenCount('Some text'));
    assert.equal(await counter.knownChatMessage([{ content: 'Some text' }]), await countChatCompletionMessages(resolved, [{ content: 'Some text' }]));
    await counter.countText('Some text');
    assert.deepEqual(counter.pending, { counts: [], ids: [] });
});

test('a remote tokenizer waits and pushes its counts', async () => {
    const resolved = /** @type {import('./tokenizer-resolve.js').ResolvedTokenizer} */ ({
        kind: 'remote', id: tokenizers.API_KOBOLD, name: 'API (KoboldAI Classic)', basis: 'remote', localCopy: null,
    });
    assert.equal(resolved.countedInPlace, undefined);
    assert.equal(await tokenizerIdentity(resolved), null);
    /** @type {string[]} */
    const asked = [];
    const fetchImpl = /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => {
        const prompt = JSON.parse(init.body).prompt;
        asked.push(prompt);
        return { ok: true, json: async () => ({ ids: Array.from(prompt, (_, i) => i) }) };
    });
    const { counting, writes } = await countingOf(resolved, 'kobold', { koboldBaseUrl: 'http://kobold.invalid', fetchImpl });
    assert.equal(await counting.known('Some text'), null, 'nothing is known before counting');

    const { store, pushed, nextPush } = fakeStore();
    const page = messages();
    const pushedOnce = nextPush();
    const records = await countForPage(store, counting, { messages: page });
    for (const message of page) {
        assert.deepEqual(records[message.node_id], { waiting: 'test-key' });
        assert.deepEqual(message.extra, { token_count_waiting: 'test-key' });
    }
    await pushedOnce;
    assert.deepEqual(pushed.flat().sort((x, y) => x.node_id.localeCompare(y.node_id)), page.map(message => ({
        node_id: message.node_id, hash: getStringHash(message.mes), key: 'test-key', count: message.mes.length,
    })));
    assert.deepEqual(asked.sort(), page.map(message => message.mes).sort());
    assert.equal(writes(), 1);
});
