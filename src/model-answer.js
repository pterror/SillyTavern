import { AsyncLocalStorage } from 'node:async_hooks';

import { fetchOutgoing } from './outgoing-fetch.js';

/** Bytes kept of an answer: its first and its last, where the services say how it ended. */
const HEAD = 32 * 1024;
const TAIL = 16 * 1024;
/** Characters of what a service says that go into one line. */
const LINE = 300;

/** The answer that the running code asks a model's server for. @type {AsyncLocalStorage<ModelAnswer>} */
export const answering = new AsyncLocalStorage();

// Ends of a whole reply, in the words of all services, in lower case.
const WHOLE = new Set(['stop', 'end_turn', 'stop_sequence', 'complete', 'eos', 'eos_token', 'word', 'tool_use', 'tool_calls', 'tool_call', 'function_call']);
const TOO_LONG = new Set(['length', 'max_tokens', 'model_length', 'limit']);
export const LENGTH = 'length';

// Any other header sent may hold a key: the user can add their own to an OpenAI-compatible connection.
const NO_SECRETS = new Set(['accept', 'accept-encoding', 'anthropic-beta', 'anthropic-version', 'client-agent', 'content-length', 'content-type', 'http-referer', 'user-agent', 'x-title']);

/**
 * @param {string} text
 * @returns {any} undefined if it isn't JSON
 */
function parsed(text) {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/**
 * @param {string} text a JSON answer, or a stream of events or lines
 * @returns {any[]} the objects in it
 */
function objectsIn(text) {
    const whole = parsed(text);
    if (whole !== undefined) return [whole].flat().filter(each => each !== null && typeof each === 'object');
    return text.split('\n').flatMap(line => {
        const json = line.replace(/^data:/, '').trim();
        const object = json.startsWith('{') ? parsed(json) : undefined;
        return object === undefined ? [] : [object];
    });
}

/**
 * @param {any} json
 * @param {boolean} isError the whole answer is one
 * @returns {string | null} what the service says went wrong
 */
function errorIn({ error, message, detail }, isError) {
    const said = [error?.message, error, ...(isError ? [message, detail, detail?.msg, detail?.[0]?.msg] : [])];
    return said.find(each => typeof each === 'string' && each !== '') ?? null;
}

/**
 * @param {any} json
 * @returns {[choice: number, reason: unknown][]}
 */
function endsIn(json) {
    const listed = (/** @type {unknown} */ list, /** @type {string} */ key) =>
        (Array.isArray(list) ? list.map((each, i) => /** @type {[number, unknown]} */ ([each?.index ?? i, each?.[key]])) : []);
    return [
        // Google
        ...listed(json.candidates, 'finishReason'),
        // OpenAI and those like it
        ...listed(json.choices, 'finish_reason'),
        // KoboldAI
        ...listed(json.results, 'finish_reason'),
        // Claude
        [0, json.stop_reason ?? json.delta?.stop_reason],
        // Cohere, and KoboldCpp's stream
        [0, json.finish_reason ?? json.delta?.finish_reason],
        // Ollama
        [0, json.done_reason],
        // llama.cpp's own API, now and before
        [json.index ?? 0, json.stop_type === 'limit' || json.stopped_limit === true ? LENGTH : null],
        // AI Horde
        [0, json.faulted === true ? 'faulted' : json.is_possible === false ? 'no worker for it' : json.is_possible === true && json.done === false ? 'timed out' : null],
    ];
}

/**
 * Tokens as a service counted them. Of OpenAI-style services and Claude, `reply` has the thinking in it.
 * @typedef {{ prompt?: number, reply?: number, thinking?: number, tools?: number, total?: number }} Usage
 */

/**
 * @param {any} json
 * @returns {Usage}
 */
function usageIn(json) {
    const google = json.usageMetadata;
    const other = json.usage ?? json.message?.usage;
    const found = google
        ? { prompt: google.promptTokenCount, reply: google.candidatesTokenCount, thinking: google.thoughtsTokenCount, tools: google.toolUsePromptTokenCount, total: google.totalTokenCount }
        : {
            prompt: other?.prompt_tokens ?? other?.input_tokens,
            reply: other?.completion_tokens ?? other?.output_tokens,
            thinking: other?.completion_tokens_details?.reasoning_tokens,
            total: other?.total_tokens,
        };
    return Object.fromEntries(Object.entries(found).filter(([, count]) => typeof count === 'number'));
}

/**
 * @param {string | URL} input
 * @param {HeadersInit | undefined} headers
 * @returns {string[]} the keys and passwords sent with a request, in each form an answer could repeat them in
 */
function secretsOf(input, headers) {
    const url = new URL(input);
    const sent = [
        ...[...new Headers(headers)].filter(([name]) => !NO_SECRETS.has(name)).flatMap(([, value]) => [value, value.replace(/^\S+\s+/, '')]),
        ...[...url.searchParams].filter(([name]) => /key|token|secret|password|auth/i.test(name)).map(([, value]) => value),
        decodeURIComponent(url.password),
    ].filter(value => value !== '');
    const forms = sent.flatMap(value => [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)]);
    // The longest first, as one can hold another.
    return [...new Set(forms)].sort((a, b) => b.length - a.length);
}

/**
 * `error`: the service said what is wrong. `unreachable`, `broken`: no answer, or not all of it. `blocked`: the prompt
 * wasn't taken. `length`, `ended`: it ended before any text. `empty`: it ended as a whole reply does. `other`: `said` is
 * the app's own.
 * @typedef {{ is: 'error' | 'unreachable' | 'broken' | 'blocked' | 'length' | 'ended' | 'empty' | 'other', said: string | null }} Why
 */

/**
 * What a model's server answered to the last request for a reply (`fetchReply`), as far as it is kept. The keys sent are
 * taken out of all it gives.
 */
export class ModelAnswer {
    /** `connection/type` of the request; '' if it isn't known. */
    service = '';
    /** @type {string | null | Promise<string | null>} */
    model = null;
    isAsked = false;
    /** When the first request was sent, epoch ms. @type {number | null} */
    #sentAt = null;
    /** When the first bytes of the last answer came, epoch ms. @type {number | null} */
    #firstAt = null;
    /** @type {number | null} null: none came */
    status = null;
    /** @type {string | null} */
    #error = null;
    /** @type {string[]} */
    #secrets = [];
    /** @type {Uint8Array[]} */
    #head = [];
    /** @type {Uint8Array[]} */
    #tail = [];
    #headSize = 0;
    #tailSize = 0;
    #size = 0;

    /**
     * @param {string | URL} input
     * @param {HeadersInit | undefined} headers
     */
    begin(input, headers) {
        this.isAsked = true;
        this.#sentAt ??= Date.now();
        this.#firstAt = null;
        this.status = null;
        this.#error = null;
        this.#secrets = secretsOf(input, headers);
        this.#head = [];
        this.#tail = [];
        this.#headSize = 0;
        this.#tailSize = 0;
        this.#size = 0;
    }

    /** @param {unknown} error */
    broke(error) {
        this.#error = String(/** @type {any} */ (error)?.message || error);
    }

    /** @param {Uint8Array} bytes */
    read(bytes) {
        this.#firstAt ??= Date.now();
        this.#size += bytes.length;
        const first = bytes.subarray(0, HEAD - this.#headSize);
        if (first.length > 0) {
            this.#head.push(first.slice());
            this.#headSize += first.length;
        }
        const rest = bytes.subarray(first.length);
        if (rest.length === 0) return;
        const last = rest.slice(-TAIL);
        this.#tail.push(last);
        this.#tailSize += last.length;
        while (this.#tailSize - this.#tail[0].length >= TAIL) this.#tailSize -= /** @type {Uint8Array} */ (this.#tail.shift()).length;
    }

    /** @param {string} text */
    clean(text) {
        return this.#secrets.reduce((left, secret) => left.replaceAll(secret, '[key removed]'), text);
    }

    /** @returns {[head: string, tail: string, omitted: number]} */
    #kept() {
        const omitted = this.#size - this.#headSize - this.#tailSize;
        const [head, tail] = [this.#head, this.#tail].map(parts => Buffer.concat(parts).toString());
        if (omitted === 0) return [this.clean(Buffer.concat([...this.#head, ...this.#tail]).toString()), '', 0];
        // Part of a key at the edge of what is left out wouldn't be found.
        const edge = this.#secrets[0]?.length ?? 0;
        return [this.clean(head.slice(0, head.length - edge)), this.clean(tail.slice(edge)), omitted + 2 * edge];
    }

    /** The answer, and what broke it off. */
    get text() {
        const [head, tail, omitted] = this.#kept();
        const body = omitted === 0 ? head : `${head}\n\n[about ${omitted} bytes left out here]\n\n${tail}`;
        return [body, this.#error === null ? '' : this.clean(this.#error)].filter(part => part !== '').join('\n\n');
    }

    #ends() {
        const [head, tail, omitted] = this.#kept();
        const objects = [...objectsIn(head), ...objectsIn(tail)];
        const isError = this.status !== null && this.status >= 400;
        /** @type {string | null} */
        let error = null;
        let blocked = null;
        /** @type {Map<number, string>} */
        const ended = new Map();
        for (const json of objects) {
            error = errorIn(json, isError) ?? error;
            blocked = json.promptFeedback?.blockReason ?? blocked;
            for (const [choice, reason] of endsIn(json)) if (typeof reason === 'string' && reason !== 'null') ended.set(choice, reason);
        }
        // Of an answer in one piece only its two ends are here. In JSON, a quote within a text has a backslash before it.
        if (objects.length === 0 && omitted > 0) {
            const said = [...tail.matchAll(/"(?:finishReason|finish_reason|stop_reason|done_reason)"\s*:\s*"([^"\\]+)"/g)].at(-1);
            if (said) ended.set(0, said[1]);
        }
        // Not a page of a proxy in front of the service.
        if (isError && error === null && !/^\s*</.test(head)) error = head.trim() || null;
        return { error: error?.slice(0, LINE) ?? null, blocked, ended };
    }

    /** @returns {Usage | null} null if the service sent no counts */
    get usage() {
        const [head, tail] = this.#kept();
        /** @type {Usage} */
        const usage = Object.assign({}, ...[...objectsIn(head), ...objectsIn(tail)].map(usageIn));
        return Object.keys(usage).length === 0 ? null : usage;
    }

    /**
     * @param {number} startedAt when the reply was asked for, epoch ms
     * @returns {{ sent: number, first: number | null, done: number } | null} ms from then until the request was sent, its
     *   answer began, and now
     */
    timing(startedAt) {
        if (this.#sentAt === null) return null;
        const since = (/** @type {number} */ at) => Math.max(0, at - startedAt);
        return { sent: since(this.#sentAt), first: this.#firstAt === null ? null : since(this.#firstAt), done: since(Date.now()) };
    }

    /** @returns {Why} why it gave no reply */
    why() {
        if (this.#error !== null) return { is: this.status === null ? 'unreachable' : 'broken', said: this.clean(this.#error).slice(0, LINE) };
        const { error, blocked, ended } = this.#ends();
        if (error !== null || (this.status ?? 0) >= 400) return { is: 'error', said: error };
        if (blocked !== null) return { is: 'blocked', said: String(blocked) };
        const reason = ended.get(0);
        if (reason === undefined || WHOLE.has(reason.toLowerCase())) return { is: 'empty', said: null };
        return TOO_LONG.has(reason.toLowerCase()) ? { is: 'length', said: null } : { is: 'ended', said: reason };
    }

    /**
     * @param {number} choice
     * @returns {string | null} why a reply that has text isn't whole, as the service said it, or `LENGTH`; null if it is
     */
    cutOff(choice) {
        if (!this.isAsked) return null;
        if (this.#error !== null) return this.clean(this.#error).slice(0, LINE);
        const { error, ended } = this.#ends();
        if (error !== null) return error;
        const reason = ended.get(choice);
        if (reason === undefined || WHOLE.has(reason.toLowerCase())) return null;
        return TOO_LONG.has(reason.toLowerCase()) ? LENGTH : reason;
    }
}

/**
 * `fetchOutgoing` for a request that has the model write a reply, and for nothing else: a turn's `ModelAnswer` notes the
 * answer as it is read.
 * @param {string | URL} input
 * @param {Parameters<typeof fetchOutgoing>[1]} init
 * @returns {Promise<Response>}
 */
export async function fetchReply(input, init = {}) {
    const answer = answering.getStore();
    if (!answer) return fetchOutgoing(input, init);
    answer.begin(input, init.headers);
    /** @type {Response} */
    let response;
    try {
        response = await fetchOutgoing(input, init);
    } catch (error) {
        answer.broke(error);
        throw error;
    }
    const { status, statusText, headers } = response;
    answer.status = status;
    if (!response.body) return response;
    const reader = response.body.getReader();
    const noted = new ReadableStream({
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) return controller.close();
                answer.read(value);
                controller.enqueue(value);
            } catch (error) {
                answer.broke(error);
                controller.error(error);
            }
        },
        cancel: reason => reader.cancel(reason),
    });
    return new Response(noted, { status, statusText, headers });
}
