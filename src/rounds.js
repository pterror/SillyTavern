/**
 * Rounds of replies: who speaks next, one turn after another, until nobody is left or it is stopped. A round doesn't
 * need the page that asked for it; pages read its turns, and any of the user's windows can stop it.
 */
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { outsideReadings, reading } from '../engine/reads.js';
import { inLastRound } from '../public/scripts/reply-round.js';
import { chatContext } from './chat-request.js';
import { promptFailure } from './damaged.js';
import { closeGenerationStop, discardGenerationById, openGenerationStop, stopGenerationById } from './generation-stop.js';
import { NotInLibrary, presentIn } from './present.js';
import { nextSpeakers, SpeakerUnknown } from './next-speakers.js';
import { openReplyTurn } from './reply-turn.js';
import { sessionHeaderOf } from './request-session.js';
import { resolveSettingsFor, settingsContextOf } from './settings-reads.js';
import { storeUserMessage, withStoredMessages } from './stored-messages.js';
import { TurnResponse, turnRequest } from './turn-response.js';
import { requestStore } from './user-stores.js';

/**
 * Answers one turn; `request.body.character_avatar` is its speaker.
 * @typedef {(request: import('express').Request, response: import('express').Response) => Promise<unknown>} Generate
 */

const KEPT_MS = 10 * 60 * 1000;
const UNSTORED = new Set(['quiet', 'impersonate']);
/** What the page asked for that holds for every turn; the rest was for the first. */
const EVERY_TURN = ['group_id', 'page_macro_context', 'response_length', 'skip_wian', 'force_name2', 'client_tools', 'stealth_tool_names', 'json_schema'];
const AUTOMATIC_SETTINGS = ['auto_swipe', 'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold', 'auto_continue'];
/** Characters; a continuation that adds no more isn't continued again. */
const TOO_SHORT_TO_CONTINUE = 5;

/** @type {Map<string, Round>} by round id and by each of its turns' generation ids */
const rounds = new Map();
let lastMark = 0;

/**
 * `changed` with a round, whenever something about a running one does or it ends; `stopped` with a round the user
 * stopped.
 */
export const roundEvents = new EventEmitter();

/**
 * @typedef {object} Turn
 * @property {number} n
 * @property {string} type
 * @property {{ avatar: string, name: string } | null} speaker null before one is chosen, and where nobody replies
 * @property {string | null} after the message the reply goes under or in place of, once known
 * @property {string} before the text a continuation is added to
 * @property {import('express').Request} request
 * @property {TurnResponse} response
 * @property {import('./generation-stop.js').StopEntry} entry
 */

/** @param {unknown} value */
const textOr = value => (typeof value === 'string' && value !== '' ? value : null);

/**
 * @param {any} written
 * @returns {Record<string, any>[]}
 */
const messagesOf = written => (Array.isArray(written?.messages) ? written.messages : []);

/** @param {string} message */
const failure = message => ({ error: { message } });

/**
 * @param {string} text
 * @param {{ minimum: number, blocked: string[], threshold: number }} rules
 * @returns {boolean} whether auto-swipe asks for another reply in its place
 */
export function isUnwantedReply(text, { minimum, blocked, threshold }) {
    const trimmed = text.trim();
    // An empty reply isn't tried again: a backend that gives nothing would be asked forever.
    if (trimmed === '') return false;
    if (minimum && trimmed.length < minimum) return true;
    if (!blocked.length || !threshold) return false;
    const found = trimmed.match(new RegExp(`\\b(${blocked.join('|')})\\b`, 'gi')) ?? [];
    return found.length >= threshold;
}

export class Round extends EventEmitter {
    /**
     * @param {{ get(name: string): string | undefined, user: any, session?: any, body: Record<string, any> }} asked
     */
    constructor(asked) {
        super();
        this.id = randomUUID();
        /** Recorded on the replies; unique in a chat. */
        this.mark = lastMark = Math.max(Date.now(), lastMark + 1);
        this.asked = asked;
        /** @type {string} */
        this.handle = asked.user.profile.handle;
        this.session = sessionHeaderOf(asked) ?? null;
        const groupId = textOr(asked.body.group_id);
        this.owner = { groupId, avatar: groupId === null ? textOr(asked.body.character_avatar) : null };
        /** @type {bigint | null} */
        this.tree = null;
        /** @type {Turn[]} */
        this.turns = [];
        /** @type {{ avatar: string }[]} */
        this.waiting = [];
        this.stopped = false;
        this.over = false;
        this.failed = false;
        /** @type {{ swipe: { minimum: number, blocked: string[], threshold: number } | null, continueTo: { tokens: number, chatCompletions: boolean } | null }} */
        this.automatic = { swipe: null, continueTo: null };
        /** Settles when the round is over. @type {Promise<void>} */
        this.done = Promise.resolve();
        rounds.set(this.id, this);
    }

    get current() {
        return this.turns[this.turns.length - 1];
    }

    #changed() {
        roundEvents.emit('changed', this);
    }

    /**
     * @param {string} type
     * @param {Record<string, any>} body
     * @returns {Turn}
     */
    #open(type, body) {
        // The page's generation id is the first turn's.
        const request = turnRequest(this.asked, { ...body, type }, this.turns.length === 0 ? {} : { 'x-generation-id': undefined });
        const response = new TurnResponse(request);
        const entry = openGenerationStop(request, /** @type {any} */ (response));
        /** @type {Turn} */
        const turn = { n: this.turns.length, type, speaker: null, after: null, before: '', request, response, entry };
        response.locals.round = {
            id: this.mark,
            began: (/** @type {{ after: string | null, before: string }} */ at) => {
                Object.assign(turn, at);
                this.#changed();
            },
        };
        // What isn't stored is of no use without the page.
        if (UNSTORED.has(type)) response.once('left', () => request.socket.emit('close'));
        this.turns.push(turn);
        rounds.set(entry.id, this);
        this.emit('turn');
        return turn;
    }

    /**
     * @param {Generate} generate
     */
    async run(generate) {
        const { body } = this.asked;
        let turn = this.#open(textOr(body.type) ?? 'normal', body);
        try {
            if (!await this.#choose(turn)) return;
            for (;;) {
                this.#say(turn);
                await this.#generate(turn, generate);
                const next = this.stopped ? null : this.#after(turn);
                if (next === null) return;
                turn = this.#open(next.type, next.body);
                turn.speaker = await this.#named(next.body.character_avatar);
            }
        } catch (error) {
            console.error('A round of replies failed:', error);
            this.failed = true;
            const { response } = this.current;
            if (response.headersSent) response.end();
            else response.status(500).send(failure('The reply couldn\'t be generated.'));
        } finally {
            closeGenerationStop(this.current.entry);
            this.over = true;
            this.emit('turn');
            this.#changed();
            setTimeout(() => {
                rounds.delete(this.id);
                for (const { entry } of this.turns) rounds.delete(entry.id);
            }, KEPT_MS).unref();
        }
    }

    /**
     * Whose turn is first; the others wait. Answers the turn itself where nobody replies.
     * @param {Turn} turn
     * @returns {Promise<boolean>} whether someone replies
     */
    async #choose(turn) {
        const { request, response } = turn;
        const { body } = request;
        const { avatar, groupId } = this.owner;
        const refuse = (/** @type {string} */ message) => {
            this.failed = true;
            response.status(400).send(failure(message));
            return false;
        };
        if (avatar === null && groupId === null) return refuse('A generation needs a character or a group.');
        try {
            const { present, speakers } = await reading(async () => {
                const chat = await chatContext(request, { avatar, group: groupId });
                if (!chat) throw new NotInLibrary(groupId === null ? `Character not found: ${avatar}` : `Group not found: ${groupId}`);
                this.tree = chat.tree;
                const { lib } = chat.store;
                const present = await presentIn(lib, { avatar: textOr(body.character_avatar), groupId });
                if (this.#stores(turn)) await this.#readSettings(chat);
                const up = await this.#lineAbove(turn, chat, present.several);
                const typed = body.user_message?.mes;
                const speakers = await nextSpeakers(turn.type, present, {
                    said: { typed: typeof typed === 'string' ? typed : '', up },
                    talkativeness: people => talkativenessOf(lib, people),
                });
                return { present, speakers };
            });
            const [first, ...waiting] = speakers;
            if (this.stopped || first === undefined) {
                await this.#storeWithoutReply(turn, this.stopped ? 'stopped' : present.people.length ? 'nobody_chosen' : 'nobody_present');
                return false;
            }
            body.character_avatar = first.avatar;
            turn.speaker = await this.#named(first.avatar);
            this.waiting = waiting;
            return true;
        } catch (error) {
            if (error instanceof NotInLibrary || error instanceof SpeakerUnknown) return refuse(error.message);
            console.error('Could not choose who replies:', error);
            return refuse(await promptFailure(this.asked.user.directories, error, 'Could not choose who replies'));
        }
    }

    /**
     * Whether more may follow the turn, which nothing does for a reply that isn't stored or for a tool's result.
     * @param {Turn} turn
     */
    #stores({ type }) {
        return !UNSTORED.has(type) && type !== 'tool_result';
    }

    /**
     * The chat's messages above the reply, last first. A round generated again goes in place of its first reply, so the
     * turn is changed to that.
     * @param {Turn} turn
     * @param {import('./chat-request.js').ChatContext} chat
     * @param {boolean} several
     * @returns {Promise<() => AsyncIterable<Record<string, any>>>}
     */
    async #lineAbove(turn, { store: { chats }, tree }, several) {
        const { body } = turn.request;
        const at = textOr(body.node_id);
        const unsent = [...messagesOf(body.first_message), ...messagesOf(body.page_messages)].reverse();
        let replaced = 0;
        if (turn.type === 'regenerate' && at !== null) {
            /** @type {Record<string, any> | undefined} */
            let last;
            for await (const message of chats.lineUp({ tree, at })) {
                last ??= message;
                if (!inLastRound(message, last, several)) break;
                body.node_id = message.node_id;
                replaced++;
            }
            if (replaced === 0) turn.type = body.type = 'normal';
        }
        return async function* () {
            yield* unsent;
            if (at === null) return;
            let passed = 0;
            for await (const message of chats.lineUp({ tree, at })) if (passed++ >= replaced) yield message;
        };
    }

    /** @param {import('./chat-request.js').ChatContext} chat */
    async #readSettings(chat) {
        const { directories } = this.asked.user;
        const answers = resolveSettingsFor(directories, await settingsContextOf(directories, { ...this.owner, chat }), AUTOMATIC_SETTINGS);
        const [swipes, minimum, blocked, threshold, continues] = AUTOMATIC_SETTINGS.map(name => /** @type {any} */ (answers[name]?.value));
        const tokens = Number(continues?.target_length ?? 400);
        this.automatic = {
            swipe: swipes === true ? { minimum: Number(minimum ?? 0), blocked: Array.isArray(blocked) ? blocked.map(String) : [], threshold: Number(threshold ?? 2) } : null,
            continueTo: continues?.enabled === true && tokens > 0 ? { tokens, chatCompletions: continues.allow_chat_completions === true } : null,
        };
    }

    /** @param {string} avatar */
    async #named(avatar) {
        const known = this.turns.find(({ speaker }) => speaker?.avatar === avatar)?.speaker;
        if (known) return known;
        const { lib } = await requestStore(this.asked);
        return { avatar, name: (await presentIn(lib, { avatar })).title };
    }

    /**
     * Tells the pages reading the turn what it is.
     * @param {Turn} turn
     */
    #say(turn) {
        const { swipe, continueTo } = this.automatic;
        const last = !this.#stores(turn) || (!this.waiting.length && swipe === null && continueTo === null);
        turn.response.setHeader('X-ST-Turn', encodeURIComponent(JSON.stringify({ round: this.id, n: turn.n, type: turn.type, speaker: turn.speaker, last })));
        this.#changed();
    }

    /**
     * @param {Turn} turn
     * @param {Generate} generate
     */
    async #generate({ request, response, entry }, generate) {
        try {
            await generate(request, /** @type {any} */ (response));
            if (!response.writableFinished) await new Promise(resolve => response.once('finish', resolve));
            await Promise.allSettled([...entry.persists]);
        } finally {
            closeGenerationStop(entry);
        }
        this.failed = response.failed;
    }

    /**
     * What follows a turn that is over: another reply in its place, more of it, or whoever waits.
     * @param {Turn} turn
     * @returns {{ type: string, body: Record<string, any> } | null}
     */
    #after(turn) {
        const { type, after, before, response, entry } = turn;
        const { body } = this.asked;
        if (!this.#stores(turn) || response.failed || entry.discarded || entry.unsaved) return null;
        const reply = entry.persisted;
        // A reply that waits for the page's tools isn't over.
        if (!reply && body.client_tools?.length) return null;
        const next = (/** @type {string} */ nextType, /** @type {string} */ avatar, /** @type {string} */ nodeId) => ({
            type: nextType,
            body: { ...Object.fromEntries(EVERY_TURN.filter(key => key in body).map(key => [key, body[key]])), character_avatar: avatar, node_id: nodeId },
        });
        const { swipe, continueTo } = this.automatic;
        // Not from the request: the backends put their own in place of its body.
        const avatar = turn.speaker?.avatar;
        if (reply && avatar) {
            // Every such reply may be unwanted, so without a page to stop it there would be no end.
            if (swipe && response.readToEnd && isUnwantedReply(reply.mes, swipe)) return next('swipe', avatar, reply.node_id);
            const added = type === 'continue' ? reply.mes.slice(before.length) : reply.mes;
            const tokens = /** @type {any} */ (reply.extra)?.text_token_count;
            const continues = continueTo && (continueTo.chatCompletions || response.getHeader('X-ST-Connection') !== 'openai');
            if (continues && added.trim().length > TOO_SHORT_TO_CONTINUE && typeof tokens === 'number' && tokens < continueTo.tokens) return next('continue', avatar, reply.node_id);
        }
        const under = reply?.node_id ?? after;
        const waited = under === null ? undefined : this.waiting.shift();
        return waited === undefined ? null : next('normal', waited.avatar, /** @type {string} */ (under));
    }

    /**
     * @param {Turn} turn
     * @param {'stopped' | 'nobody_chosen' | 'nobody_present'} why
     */
    async #storeWithoutReply({ request, response }, why) {
        const express = /** @type {any} */ (response);
        const turn = await openReplyTurn(request, express);
        if (!turn) return;
        const { chat, prompt, userMessage } = turn;
        if (userMessage && !await storeUserMessage(express, { chat, anchorNodeId: prompt.nodeId ?? null, ref: request.body.user_message_ref, message: userMessage })) return;
        response.send(withStoredMessages({ no_reply: why }, express));
    }

    /**
     * @param {number} n
     * @returns {Promise<Turn | null>} once it has started; null when the round ended before it
     */
    async turn(n) {
        while (!this.turns[n]) {
            if (this.over) return null;
            await new Promise(resolve => this.once('turn', resolve));
        }
        return this.turns[n];
    }
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./present.js').Person[]} people
 * @returns {Promise<Map<string, number>>}
 */
async function talkativenessOf(lib, people) {
    const cards = await lib.cardsWith(people.map(person => person.id), ['extensions.talkativeness']);
    const stated = cards.map(each => parseFloat(each?.card.data?.extensions?.talkativeness));
    return new Map(people.flatMap((person, i) => (Number.isNaN(stated[i]) ? [] : [[person.avatar, stated[i]]])));
}

/**
 * Starts a round, which runs apart from the request that asks for it.
 * @param {ConstructorParameters<typeof Round>[0]} asked
 * @param {Generate} generate
 */
export function startRound(asked, generate) {
    const round = new Round(asked);
    round.done = outsideReadings(() => round.run(generate));
    return round;
}

/**
 * @param {string} id a round's, or the generation id of one of its turns
 * @param {string | undefined} handle
 */
export function roundOf(id, handle) {
    const round = rounds.get(id);
    return round && round.handle === handle ? round : undefined;
}

/**
 * @param {string} handle
 * @returns {Round[]} in the order they started
 */
export const runningRounds = handle => [...new Set(rounds.values())].filter(round => round.handle === handle && !round.over);

/** @param {Round} round */
function endAfterTurn(round) {
    if (round.over || round.stopped) return;
    round.stopped = true;
    roundEvents.emit('stopped', round);
}

/**
 * Stops a generation and the round it is a turn of. What was generated is kept.
 * @param {string} id a round's, or a generation's
 * @param {string | undefined} handle
 * @returns {Promise<Awaited<ReturnType<typeof stopGenerationById>> & { turn?: number }>} of the generation, or of the
 *   round's last one; `turn`: the number of the round's last one
 */
export async function stopRound(id, handle) {
    const round = roundOf(id, handle);
    if (!round) return stopGenerationById(id, handle);
    endAfterTurn(round);
    const { current } = round;
    const asked = round.turns.find(turn => turn.entry.id === id) ?? current;
    const [stopped] = await Promise.all([...new Set([asked, current])].map(turn => stopGenerationById(turn.entry.id, handle)));
    return { ...stopped, turn: round.turns.length - 1 };
}

/**
 * Stops the round a generation is a turn of and deletes the generation's reply.
 * @param {string} id
 * @param {string | undefined} handle
 */
export async function discardInRound(id, handle) {
    const round = roundOf(id, handle);
    if (round) endAfterTurn(round);
    return discardGenerationById(id, handle);
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 */
export async function handleGenerationStop(request, response) {
    const result = await stopRound(request.params.id, request.user?.profile?.handle);
    return response.status(result.state === 'unknown' ? 404 : 200).json(result);
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 */
export async function handleGenerationDiscard(request, response) {
    const result = await discardInRound(request.params.id, request.user?.profile?.handle);
    return response.status(result.state === 'unknown' ? 404 : result.state === 'failed' ? 500 : 200).json(result);
}
