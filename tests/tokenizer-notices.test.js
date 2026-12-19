import { beforeAll, beforeEach, describe, expect, jest, test, mock } from 'bun:test';
import { resetModules } from './util/reset-modules.js';

function makeStorage() {
    const map = new Map();
    return {
        getItem: jest.fn((k) => (map.has(k) ? map.get(k) : null)),
        setItem: jest.fn((k, v) => { map.set(k, String(v)); }),
        removeItem: jest.fn((k) => { map.delete(k); }),
        clear: jest.fn(() => map.clear()),
    };
}

class FakeNode {
    /**
     * @param {string} tag
     * @param {string} [className]
     */
    constructor(tag, className = '') {
        this.tag = tag;
        this.className = className;
        this.ownText = '';
        /** @type {FakeNode[]} */
        this.children = [];
        /** @type {FakeNode|null} */
        this.parent = null;
        /** @type {Record<string, string>} */
        this.attrs = {};
    }

    get textContent() {
        return this.ownText + this.children.map(child => child.textContent).join('');
    }

    /** @param {string} selector */
    matches(selector) {
        const [tag, cls] = selector.split('.');
        return (!tag || tag === this.tag) && (!cls || this.className.split(' ').includes(cls));
    }

    sibling(offset) {
        const siblings = this.parent?.children ?? [];
        return siblings[siblings.indexOf(this) + offset] ?? null;
    }

    insert(node, offset) {
        node.parent?.children.splice(node.parent.children.indexOf(node), 1);
        const siblings = this.parent.children;
        siblings.splice(siblings.indexOf(this) + offset, 0, node);
        node.parent = this.parent;
    }
}

class FakeQuery {
    /** @param {FakeNode[]} nodes */
    constructor(nodes) {
        this.nodes = nodes;
        this.length = nodes.length;
        nodes.forEach((node, i) => { this[i] = node; });
    }

    prev(selector) {
        const node = this.nodes[0]?.sibling(-1);
        return new FakeQuery(node && node.matches(selector) ? [node] : []);
    }

    next(selector) {
        const node = this.nodes[0]?.sibling(1);
        return new FakeQuery(node && node.matches(selector) ? [node] : []);
    }

    before(content) {
        this.nodes[0].insert(fake$(content).nodes[0], 0);
        return this;
    }

    after(content) {
        this.nodes[0].insert(fake$(content).nodes[0], 1);
        return this;
    }

    text(value) {
        if (value === undefined) {
            return this.nodes.map(node => node.textContent).join('');
        }
        this.nodes.forEach(node => { node.children = []; node.ownText = String(value); });
        return this;
    }

    empty() {
        this.nodes.forEach(node => { node.children = []; node.ownText = ''; });
        return this;
    }

    append(content) {
        const child = fake$(content).nodes[0];
        child.parent = this.nodes[0];
        this.nodes[0].children.push(child);
        return this;
    }

    attr(name, value) {
        if (value === undefined) {
            return this.nodes[0]?.attrs[name];
        }
        this.nodes.forEach(node => { node.attrs[name] = String(value); });
        return this;
    }
}

/**
 * @param {string|FakeNode|FakeQuery} content
 * @returns {FakeQuery}
 */
function fake$(content) {
    if (content instanceof FakeQuery) return content;
    if (content instanceof FakeNode) return new FakeQuery([content]);
    const match = /^<(\w+)(?: class="([^"]*)")?>/.exec(String(content));
    if (!match) throw new Error(`fake $ can't handle ${content}`);
    return new FakeQuery([new FakeNode(match[1], match[2] ?? '')]);
}

/**
 * @param {string} text
 */
function makeCounter(text) {
    const parent = new FakeNode('div');
    const counter = new FakeNode('span', 'token_counter');
    counter.ownText = text;
    counter.parent = parent;
    parent.children.push(counter);
    return { parent, counter };
}

const tokenizerIds = { NONE: 0, OPENAI: 2, LLAMA3: 12, GEMMA: 13, API_TEXTGENERATIONWEBUI: 9, BEST_MATCH: 99 };

const settings = {
    mainApi: 'textgenerationwebui',
    power_user: { tokenizer: tokenizerIds.BEST_MATCH, token_padding: 64 },
    textgen: { type: 'llamacpp', llamacpp_model: 'm1', server_urls: { llamacpp: 'http://127.0.0.1:8080' } },
    oai: { chat_completion_source: 'nanogpt', nanogpt_model: 'claude-sonnet-4' },
};

/** @type {Array<{url: string, async: boolean, body: any}>} */
let requests;
/** @type {(url: string, body: any) => any} */
let respond;

global.jQuery = {
    ajax: jest.fn((options) => {
        const body = options.data ? JSON.parse(options.data) : undefined;
        requests.push({ url: options.url, async: options.async !== false, body });
        const data = respond(options.url, body);
        options.success?.(data);
        return Promise.resolve(data);
    }),
};
global.$ = fake$;
global.document = {};

mock.module('../public/lib.js', () => ({ localforage: { createInstance: () => ({ removeItem: async () => {} }) } }));
mock.module('../public/script.js', () => ({ nai_settings: { model_novel: 'kayra-v1' } }));
// A getter: bun:test evaluates a mock's factory once, where Jest evaluated it again after each module reset.
mock.module('../public/scripts/generation-params.js', () => ({ get main_api() { return settings.mainApi; } }));
mock.module('../public/scripts/events.js', () => ({ event_types: {}, eventSource: { on: jest.fn() } }));
mock.module('../public/scripts/power-user.js', () => ({ power_user: settings.power_user }));
mock.module('../public/scripts/chat-completion-settings.js', () => ({
    chat_completion_sources: { CUSTOM: 'custom' },
    getChatCompletionModel: () => settings.oai.nanogpt_model,
    oai_settings: settings.oai,
}));
mock.module('../public/scripts/utils.js', () => ({
    debounce: (fn) => fn,
    getStringHash: (str) => [...String(str)].reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) | 0, 7),
}));
mock.module('../public/scripts/kai-settings.js', () => ({ kai_settings: { api_server: '' } }));
mock.module('../public/scripts/textgen-settings.js', () => ({
    SERVER_INPUTS: {},
    textgen_types: { LLAMACPP: 'llamacpp', OLLAMA: 'ollama' },
    textgenerationwebui_settings: settings.textgen,
    getTextGenServer: (type) => settings.textgen.server_urls[type ?? settings.textgen.type] ?? '',
    getTextGenModel: (s) => (s ?? settings.textgen).llamacpp_model || undefined,
}));
mock.module('../public/scripts/horde.js', () => ({ horde_settings: { models: [] } }));
mock.module('../public/scripts/chat-store.js', () => ({ currentChatOwner: () => null, takeMessageCounts: () => {} }));

const unknownModel = 'No tokenizer is known for this model, so token counts are estimates. A tokenizer can be picked in Advanced Formatting → Tokenizer.';
const trimEstimate = 'The backend\'s tokenizer failed, so the prompt was fitted to the context by an estimated token count.';

/**
 * @param {string} basis
 */
function tokenizerDescription(basis) {
    const estimated = basis === 'failed' || basis === 'unknown';
    return {
        id: estimated ? (basis === 'failed' ? tokenizerIds.API_TEXTGENERATIONWEBUI : tokenizerIds.NONE) : tokenizerIds.GEMMA,
        name: basis === 'fallback' ? 'Gemma / Gemini' : 'API (llama.cpp)',
        basis,
        key: `textgenerationwebui|llamacpp|http://127.0.0.1:8080|${settings.textgen.llamacpp_model}|api_textgenerationwebui`,
        messages: { dropped: { one: '{entries}', many: '{entries}' }, trimEstimate, unknownModel },
    };
}

/**
 * @param {ReturnType<typeof answer>} tokenizer
 */
function warningsFor(tokenizer) {
    if (tokenizer.basis === 'failed') {
        return [{ kind: 'estimate', key: tokenizer.key, message: `The backend's tokenizer failed, so token counts are estimates. (${tokenizer.key})` }];
    }
    if (tokenizer.basis === 'fallback') {
        return [{ kind: 'fallback-copy', key: tokenizer.key, message: `Local copy used. (${tokenizer.key})` }];
    }
    return [];
}

/**
 * @param {string} basis
 */
function respondWith(basis) {
    return (url, body) => {
        const tokenizer = tokenizerDescription(basis);
        const warnings = warningsFor(tokenizer);
        const extra = warnings.length > 0 ? { warnings } : {};
        switch (url) {
            case '/api/tokenizers/current/count':
                return body.messages
                    ? { count: 7, tokenizer, ...extra }
                    : { counts: body.texts.map(text => text.length + body.padding), tokenizer, ...extra };
            case '/api/tokenizers/current/encode':
                return { ids: body.texts.map(() => [1, 2]), tokenizer, ...extra };
            case '/api/tokenizers/current/decode':
                return { text: 'ab', chunks: ['a', 'b'], tokenizer, ...extra };
            case '/api/tokenizers/current/trim':
                return { text: 'trimmed', tokenizer, ...extra };
            default:
                return { tokenizer };
        }
    };
}

/** @type {typeof import('../public/scripts/tokenizers.js')} */
let tokenizersModule;

/**
 * @param {string} api
 */
async function useApi(api) {
    settings.mainApi = api;
    resetModules();
    tokenizersModule = await import('../public/scripts/tokenizers.js');
}

let showTokenizerWarnings;
let renderCountBasis;

beforeAll(async () => {
    ({ showTokenizerWarnings, renderCountBasis } = await import('../public/scripts/tokenizer-notices.js'));
});

beforeEach(() => {
    globalThis.toastr = { warning: jest.fn() };
    globalThis.sessionStorage = makeStorage();
    requests = [];
    respond = respondWith('remote');
    settings.textgen.llamacpp_model = 'm1';
});

const estimate = (key) => ({ kind: 'estimate', key, message: `Counts are estimates for ${key}` });

describe('showTokenizerWarnings', () => {
    test('toasts a repeated estimate key once', () => {
        showTokenizerWarnings([estimate('textgen|llamacpp|u|m1|t')]);
        showTokenizerWarnings([estimate('textgen|llamacpp|u|m1|t')]);
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(1);
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Counts are estimates for textgen|llamacpp|u|m1|t');
    });

    test('toasts a dropped warning on every call', () => {
        const dropped = { kind: 'dropped', key: 'k', message: 'Dropped: a, b', entries: ['a', 'b'] };
        showTokenizerWarnings([dropped]);
        showTokenizerWarnings([dropped]);
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(2);
    });

    test('toasts again for a new model key', () => {
        showTokenizerWarnings([estimate('textgen|llamacpp|u|m1|t')]);
        showTokenizerWarnings([estimate('textgen|llamacpp|u|m2|t')]);
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(2);
    });

    test('toasts when storage throws', () => {
        globalThis.sessionStorage = {
            getItem: jest.fn(() => { throw new Error('denied'); }),
            setItem: jest.fn(() => { throw new Error('denied'); }),
        };
        expect(() => showTokenizerWarnings([estimate('k')])).not.toThrow();
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(1);
    });
});

describe('renderCountBasis', () => {
    /**
     * @param {FakeNode} parent
     * @returns {string[]}
     */
    const layout = (parent) => parent.children.map(child => `${child.className}:${child.textContent}`);

    test('marks an unknown basis with ~ and a titled marker', () => {
        const { parent, counter } = makeCounter('120');
        renderCountBasis(counter, tokenizerDescription('unknown'));
        expect(layout(parent)).toEqual(['token_count_approx:~', 'token_counter:120', 'token_count_basis:']);
        const icon = parent.children[2].children[0];
        expect(icon.tag).toBe('i');
        expect(icon.className).toBe('fa-solid fa-circle-question');
        expect(icon.attrs.title).toBe(unknownModel);
    });

    test('marks a failed basis like an unknown one', () => {
        const { parent, counter } = makeCounter('120');
        renderCountBasis(new FakeQuery([counter]), tokenizerDescription('failed'));
        expect(layout(parent)).toEqual(['token_count_approx:~', 'token_counter:120', 'token_count_basis:']);
        expect(parent.children[2].children[0].className).toBe('fa-solid fa-circle-question');
    });

    test('omits the marker title without wording in the response', () => {
        const { parent, counter } = makeCounter('120');
        renderCountBasis(counter, { ...tokenizerDescription('unknown'), messages: {} });
        expect(parent.children[2].children[0].attrs.title).toBeUndefined();
    });

    test('renders nothing for other bases or no response', () => {
        for (const tokenizer of [tokenizerDescription('fallback'), tokenizerDescription('none'), tokenizerDescription('remote'), tokenizerDescription('local'), null, undefined]) {
            const { parent, counter } = makeCounter('120');
            renderCountBasis(counter, tokenizer);
            expect(layout(parent)).toEqual(['token_count_approx:', 'token_counter:120', 'token_count_basis:']);
            expect(parent.children[2].children).toHaveLength(0);
        }
    });

    test('reuses its siblings on re-render', () => {
        const { parent, counter } = makeCounter('120');
        renderCountBasis(counter, tokenizerDescription('unknown'));
        renderCountBasis(counter, tokenizerDescription('fallback'));
        renderCountBasis(new FakeQuery([counter]), tokenizerDescription('failed'));
        expect(parent.children).toHaveLength(3);
        expect(layout(parent)).toEqual(['token_count_approx:~', 'token_counter:120', 'token_count_basis:']);
        expect(parent.children[2].children).toHaveLength(1);
        renderCountBasis(counter, tokenizerDescription('remote'));
        expect(layout(parent)).toEqual(['token_count_approx:', 'token_counter:120', 'token_count_basis:']);
        expect(counter.textContent).toBe('120');
    });
});

describe('decodeCurrentTokens', () => {

    test('shows no warning for a failed basis', async () => {
        await useApi('textgenerationwebui');
        respond = respondWith('failed');
        tokenizersModule.decodeCurrentTokens([1, 2]);
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
    });

});


describe('showTrimEstimateWarning', () => {

    test('shows no warning and sends no request without a cached response', async () => {
        await useApi('textgenerationwebui');
        tokenizersModule.showTrimEstimateWarning();
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
        expect(requests).toEqual([]);
    });
});
