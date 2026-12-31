/**
 * Rounds of replies: who speaks next, one turn after another, until nobody is left or it is stopped. A round doesn't
 * need the page that asked for it; pages read its turns, and any of the user's windows can stop it.
 */
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { outsideReadings, reading } from '../engine/reads.js';
import { inLastRound } from './reply-round.js';
import { chatContext, chatSettings, pointOfReply } from './chat-request.js';
import { storeUnsaved } from './assistant-reply-persist.js';
import { promptFailure } from './damaged.js';
import { keepFailed } from './failed-replies.js';
import { closeGenerationStop, dropGeneration, openGenerationStop, stopGenerationById } from './generation-stop.js';
import { ModelAnswer, answering } from './model-answer.js';
import { greetingShown } from './pending-first-message.js';
import { CHOOSING, NotInLibrary, REPLY_RULE_SETTINGS, presentAt, presentIds, replyRulesOf } from './present.js';
import { nextSpeakers, SpeakerUnknown } from './next-speakers.js';
import { UNSTORED, storeAsked } from './reply-turn.js';
import { sessionHeaderOf } from './request-session.js';
import { idIn, resolveSettingsFor } from './settings-reads.js';
import { withStoredMessages } from './stored-messages.js';
import { TurnResponse, turnRequest } from './turn-response.js';
import { requestStore } from './user-stores.js';
import { putWithTyped } from './written-for-user.js';

/**
 * Answers one turn; `request.body.speaker` says who replies.
 * @typedef {(request: import('express').Request, response: import('express').Response) => Promise<unknown>} Generate
 */

const KEPT_MS = 10 * 60 * 1000;
/** How often at most pages are told that a reply grew. */
const WRITTEN_EVERY_MS = 50;
/** What the page asked for that holds for every turn; the rest was for the first. */
const EVERY_TURN = ['history', 'response_length', 'skip_wian', 'force_name2', 'client_tools', 'stealth_tool_names', 'json_schema'];
const AUTOMATIC_SETTINGS = ['auto_swipe', 'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold', 'auto_continue'];
/** Characters; a continuation that adds no more isn't continued again. */
const TOO_SHORT_TO_CONTINUE = 5;

/** @type {Map<string, Round>} by round id and by each of its turns' generation ids */
const rounds = new Map();
/** The last round being stored, by user and history: each finds what the ones before it stored. @type {Map<string, Promise<void>>} */
const accepting = new Map();
let lastMark = 0;

/**
 * `changed` with a round, whenever something about a running one does or it ends; `stopped` with a round the user
 * stopped; `typed` with one that put what it wrote with what the user typed.
 */
export const roundEvents = new EventEmitter();

/**
 * @typedef {object} Turn
 * @property {number} n
 * @property {string} type
 * @property {{ id: string, avatar: string, name: string } | null} speaker null before one is chosen, and where nobody replies
 * @property {string | null} after the message the reply goes under or in place of; null for the start
 * @property {string} before the text a continuation is added to
 * @property {(() => { mes: string, extra: { reasoning: string } }) | null} written the reply so far, as it would be
 *   stored; null before the model wrote anything
 * @property {(() => Promise<string | null>) | null} keep `keepReply`; null until the prompt is built
 * @property {(() => Promise<void>) | null} finishKept `finishKeptReply`
 * @property {(() => string) | null} unstored the text so far of a reply that isn't stored; null until its prompt is built
 * @property {string | null} into the message the reply is stored as already, because something was said under it
 * @property {ModelAnswer} answer what the model's server answered
 * @property {import('express').Request} request
 * @property {TurnResponse} response
 * @property {import('./generation-stop.js').StopEntry} entry
 */

/**
 * The reply a page showed being written at the end of the line as the user sent a message.
 * @typedef {{ round: string, turn: number, hadText: boolean }} During
 */

/** @param {unknown} value */
const textOr = value => (typeof value === 'string' && value !== '' ? value : null);

/** @param {string} message */
const failure = message => ({ error: { message } });

/**
 * Whether the user can have seen anything of the reply itself, reasoning aside.
 * @param {Turn} turn
 */
function hasText({ written, before }) {
    const { mes = '' } = written?.() ?? {};
    return mes.trim() !== '' && mes !== before;
}

/**
 * Stores what is written of a turn's reply, if it isn't yet.
 * @param {Turn} turn
 * @returns {Promise<string | null>} the message it is
 */
async function keep(turn) {
    turn.into ??= turn.entry.persisted?.node_id ?? await turn.keep?.() ?? null;
    return turn.into;
}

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
     * @param {{ during?: During, isForUser?: boolean, isAwaited?: boolean }} [o] `isForUser`: it writes the user's next
     *   message, which goes with what they typed, whether a page is there or not. `isAwaited`: whoever started it takes
     *   the text of its only turn, or its `error`, once it is `done`
     */
    constructor(asked, { during, isForUser = false, isAwaited = false } = {}) {
        super();
        this.id = randomUUID();
        /** Recorded on the replies; unique in a chat. */
        this.mark = lastMark = Math.max(Date.now(), lastMark + 1);
        this.asked = asked;
        /** @type {string} */
        this.handle = asked.user.profile.handle;
        this.session = sessionHeaderOf(asked) ?? null;
        this.tree = idIn(asked.body.history);
        /** @type {Turn[]} */
        this.turns = [];
        /** @type {{ id: bigint }[]} */
        this.waiting = [];
        this.stopped = false;
        /** Whether another round replies in its place. */
        this.dropped = false;
        /** Settles when it is stopped. @type {{ promise: Promise<void>, resolve: () => void }} */
        this.ending = Promise.withResolvers();
        this.over = false;
        this.during = during;
        this.isForUser = isForUser;
        this.isAwaited = isAwaited;
        /** Whether what it wrote for the user had nowhere to go. */
        this.isLost = false;
        /** What the user said that it is the first to reply to. @type {string[]} */
        this.said = typeof asked.body.message?.text === 'string' ? [asked.body.message.text] : [];
        /** Whom the user asked to reply. @type {string | null} */
        this.speaker = textOr(asked.body.speaker);
        /** The round writing the reply above what this one replies to. @type {Round | null} */
        this.follows = null;
        /** The one that follows this one. @type {Round | null} */
        this.next = null;
        /** What must have ended before its message is stored. @type {Promise<unknown>[]} */
        this.storesAfter = [];
        /** What must have ended before it replies. @type {Promise<unknown>[]} */
        this.repliesAfter = [];
        this.failed = false;
        /** Whether what the user said first is stored; pages aren't told of the round before. */
        this.accepted = false;
        this.began = false;
        /** Last message of the round this one is generated instead of. @type {string | null} */
        this.regenerated = null;
        /** Why there is no reply, for the user, until they dismiss it. @type {string | null} */
        this.error = null;
        /** Whether why there is no reply is kept with the message instead (failed-replies.js). */
        this.isKept = false;
        /** Why nobody replies, where that needs an explanation. @type {string | null} */
        this.nobody = null;
        /** Set where `error` is why a prompt was never sent. @type {import('@st/replies/protocol').Unsent | null} */
        this.unsent = null;
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        this.telling = undefined;
        /** @type {{ swipe: { minimum: number, blocked: string[], threshold: number } | null, continueTo: { tokens: number, chatCompletions: boolean } | null }} */
        this.automatic = { swipe: null, continueTo: null };
        /** Settles when the round is over. @type {Promise<void>} */
        this.done = Promise.resolve();
        rounds.set(this.id, this);
    }

    get current() {
        return this.turns[this.turns.length - 1];
    }

    /** Whether the reply above what it replies to is still being written. */
    get isWaiting() {
        return this.follows !== null && !this.follows.over;
    }

    #changed() {
        clearTimeout(this.telling);
        this.telling = undefined;
        roundEvents.emit('changed', this);
    }

    #changedSoon() {
        this.telling ??= setTimeout(() => this.#changed(), WRITTEN_EVERY_MS);
    }

    /**
     * Resolves once the user's message is stored, or the round ended before that. Who replies, the prompt and the model
     * come after it: what goes wrong there is told as the reply's `error`.
     * @returns {Promise<void>}
     */
    async accepting() {
        if (this.accepted || this.over) return;
        await Promise.race([new Promise(resolve => this.once('accepted', resolve)), this.done]);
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
        const turn = {
            n: this.turns.length,
            type,
            speaker: null,
            after: textOr(body.node_id),
            before: '',
            written: null,
            keep: null,
            finishKept: null,
            unstored: null,
            into: null,
            answer: new ModelAnswer(),
            request,
            response,
            entry,
        };
        response.locals.round = {
            id: this.mark,
            answer: turn.answer,
            regenerated: () => this.regenerated,
            began: (/** @type {Pick<Turn, 'after' | 'before' | 'keep' | 'finishKept'>} */ at) => {
                Object.assign(turn, at);
                this.began = true;
                this.#changed();
            },
            wrote: (/** @type {NonNullable<Turn['written']>} */ written) => {
                turn.written = written;
                this.#changedSoon();
            },
            unstored: (/** @type {NonNullable<Turn['unstored']>} */ text) => {
                turn.unstored = text;
            },
        };
        // Any other that isn't stored is of no use without the page.
        if (UNSTORED.has(type) && !this.isForUser) response.once('left', () => request.socket.emit('close'));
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
            if (!await this.#accept(turn)) return;
            if (!await this.#comesUp(turn)) return;
            if (!await this.#choose(turn, this.said.join('\n'))) return;
            for (;;) {
                this.#say(turn);
                await this.#generate(turn, generate);
                if (this.isForUser) await this.#give(turn);
                const next = this.stopped ? null : this.#after(turn);
                if (next === null) return;
                turn = this.#open(next.type, next.body);
                turn.speaker = await this.#named(BigInt(next.body.speaker));
            }
        } catch (error) {
            console.error('A round of replies failed:', error);
            this.failed = true;
            const { response } = this.current;
            if (response.headersSent) response.end();
            else response.status(500).send(failure('The reply couldn\'t be generated.'));
        } finally {
            closeGenerationStop(this.current.entry);
            this.error = this.#errorOf(this.current);
            this.unsent = this.#unsentOf(this.current);
            if (this.error !== null) await this.#keepFailed(this.current, this.error);
            this.over = true;
            this.emit('turn');
            this.#changed();
            this.#forgetLater();
        }
    }

    /**
     * Keeps a request that gave no reply with the message it was for, in place of `error`.
     * @param {Turn} turn
     * @param {string} error
     */
    async #keepFailed({ type, answer, into, after, entry }, error) {
        if (!answer.isAsked || UNSTORED.has(type) || this.isForUser || this.dropped || entry.unsaved || this.tree === null) return;
        const why = answer.why();
        try {
            await keepFailed(await requestStore(this.asked), this.tree, into ?? after, {
                service: answer.service,
                model: await answer.model || null,
                status: answer.status,
                why: why.is === 'empty' && this.failed ? { is: 'other', said: error } : why,
            }, answer.text);
            this.error = null;
            this.isKept = true;
        } catch (problem) {
            console.error('Could not keep a failed reply:', problem);
        }
    }

    /**
     * Puts what the model wrote for the user with what they typed.
     * @param {Turn} turn
     */
    async #give(turn) {
        const text = turn.unstored?.().trim() ?? '';
        if (text === '') this.nobody = 'The model wrote nothing.';
        else if (await putWithTyped(this.asked, text)) roundEvents.emit('typed', this);
        else this.isLost = true;
    }

    /** Whether the last reply was written but couldn't be stored, so that nothing but this round has it. */
    get isUnsaved() {
        return this.over && Boolean(this.current.entry.unsaved);
    }

    /** Tries again to store the reply that couldn't be. */
    async save() {
        await storeUnsaved(this.current.entry);
        this.error = this.#errorOf(this.current);
        this.#changed();
        if (!this.isUnsaved) this.#forgetLater();
    }

    /** Ends telling the user that there is no reply. One that isn't stored is thrown away. */
    dismiss() {
        this.error = null;
        this.current.entry.unsaved = null;
        this.#changed();
        this.#forgetLater();
    }

    #forgetLater() {
        setTimeout(() => {
            if (this.isUnsaved) return;
            rounds.delete(this.id);
            for (const { entry } of this.turns) rounds.delete(entry.id);
        }, KEPT_MS).unref();
    }

    /**
     * @param {Turn} turn the round's last
     * @returns {import('@st/replies/protocol').Unsent | null}
     */
    #unsentOf({ response, entry, answer }) {
        if (this.error === null || answer.isAsked || entry.unsaved || this.isLost || this.nobody !== null) return null;
        try {
            return { overBudget: JSON.parse(Buffer.concat(response.chunks).toString()).over_budget ?? null };
        } catch {
            return { overBudget: null };
        }
    }

    /**
     * @param {Turn} turn the round's last
     * @returns {string | null} null when it has a reply, or needs none
     */
    #errorOf({ type, response, entry, answer }) {
        if (entry.unsaved) return `The reply couldn't be saved (${entry.unsaved.reason}).`;
        if (this.isLost) return 'The messages it was for are gone.';
        if (this.stopped || entry.discarded || (UNSTORED.has(type) && !this.isForUser && !this.isAwaited)) return null;
        // The one that follows tells how it goes from there.
        if (this.next && !this.next.over) return null;
        if (!this.failed && this.nobody !== null) return this.nobody;
        // A reply that waits for the page's tools isn't stored yet.
        if (!this.failed) return this.began && !entry.persisted && !this.asked.body.client_tools?.length ? 'The model gave no reply.' : null;
        try {
            const { error } = JSON.parse(Buffer.concat(response.chunks).toString());
            if (typeof error?.message === 'string' && error.message !== '') return answer.clean(error.message);
        } catch { /* Not every backend's error is JSON. */ }
        return 'The reply couldn\'t be generated.';
    }

    /**
     * @param {Turn} turn the first
     * @returns {Promise<boolean>} false if the user's message couldn't be stored
     */
    async #accept(turn) {
        const { request, response } = turn;
        const where = `${this.handle}/${this.tree}`;
        const storing = (accepting.get(where) ?? Promise.resolve()).then(async () => {
            if ((this.said.length > 0 || this.during) && this.#stores(turn)) await this.#place(turn);
            return storeAsked(request, /** @type {any} */ (response));
        });
        const stored = storing.then(() => {}, () => {});
        accepting.set(where, stored);
        void stored.then(() => {
            if (accepting.get(where) === stored) accepting.delete(where);
        });
        if (!await storing) {
            this.failed = true;
            return false;
        }
        turn.after = textOr(request.body.node_id);
        this.accepted = true;
        this.emit('accepted');
        this.#changed();
        return true;
    }

    /**
     * Has what the user asks for go where the page showed it: under a reply that had text, which goes on; else where the page
     * says, in place of the replies there that had none.
     * @param {Turn} turn the first
     */
    async #place(turn) {
        const { body } = turn.request;
        const known = this.during && roundOf(this.during.round, this.handle);
        const shown = known?.tree === this.tree ? known : null;
        const reply = this.during?.hadText ? shown?.turns[this.during.turn] : undefined;
        if (shown && reply) {
            const said = shown.next;
            // Before anything else is awaited, so that nobody else has a turn before the message's.
            if (!shown.over && reply === shown.current) this.#follow(shown);
            else shown.drop(this);
            const into = await keep(reply);
            if (into !== null) {
                body.node_id = into;
                delete body.greeting;
            }
            // Another device said something there that the page didn't have yet.
            if (said?.isWaiting && said !== this) {
                said.drop(this);
                if (await this.#isThere(said.current.after)) body.node_id = said.current.after;
            }
        } else {
            const at = textOr(body.node_id);
            for (const round of runningRounds(this.handle)) {
                if (round === this || round.tree !== this.tree || !round.accepted) continue;
                const { current } = round;
                if (round === shown || (current.type === 'normal' && current.after === at && !hasText(current))) round.drop(this);
            }
        }
        turn.after = textOr(body.node_id);
        if (this.speaker !== null) body.speaker = this.speaker;
        await Promise.all(this.storesAfter);
    }

    /** @param {Round} round */
    #follow(round) {
        this.follows = round;
        round.next = this;
        this.repliesAfter.push(round.done);
    }

    /**
     * Ends it because `by` replies in its place, to what this one was to reply to as well. Nothing is left of the reply
     * being written.
     * @param {Round} by
     */
    drop(by) {
        // What was said under a reply keeps it.
        if (this.over || this.current.into !== null) return;
        const { entry, type } = this.current;
        this.dropped = true;
        this.stopped = true;
        if (this.turns.length === 1 && type === 'normal' && !entry.persisted) {
            by.said.unshift(...this.said);
            by.speaker ??= this.speaker;
        }
        if (!entry.done) {
            const { gone, halted } = dropGeneration(entry);
            by.storesAfter.push(gone);
            by.repliesAfter.push(halted);
        }
        by.repliesAfter.push(this.done, ...this.repliesAfter);
        if (this.follows) by.#follow(this.follows);
        this.ending.resolve();
        this.#changed();
    }

    /** @param {string | null} nodeId */
    async #isThere(nodeId) {
        return nodeId === null || await (await requestStore(this.asked)).chats.messageOf(/** @type {bigint} */ (this.tree), nodeId) !== null;
    }

    /**
     * Waits for the replies that come first.
     * @param {Turn} turn the first
     * @returns {Promise<boolean>} false if it was stopped, or what it was to reply to was deleted
     */
    async #comesUp(turn) {
        await Promise.race([this.ending.promise, Promise.all(this.repliesAfter)]);
        if (this.follows && !await this.#isThere(turn.after)) this.stopped = true;
        if (!this.stopped) return true;
        turn.response.send(withStoredMessages({ no_reply: 'stopped' }, /** @type {any} */ (turn.response)));
        return false;
    }

    /**
     * Whose turn is first; the others wait. Answers the turn itself where nobody replies.
     * @param {Turn} turn
     * @param {string} typed what the user said with it
     * @returns {Promise<boolean>} whether someone replies
     */
    async #choose(turn, typed) {
        const { request, response } = turn;
        const { body } = request;
        const refuse = (/** @type {string} */ message) => {
            this.failed = true;
            response.status(400).send(failure(message));
            return false;
        };
        try {
            const { present, speakers, nobody } = await reading(async () => {
                const chat = await chatContext(request, body.history);
                if (!chat) throw new NotInLibrary('History not found.');
                const { lib } = chat.store;
                const point = await pointOfReply(chat, { nodeId: textOr(body.node_id) });
                const present = await presentAt(lib, point, { speaker: idIn(body.speaker) });
                const rules = await this.#readSettings(chat, point);
                const up = await this.#lineAbove(turn, chat, present.several);
                const speakers = await nextSpeakers(turn.type, present, rules, {
                    said: { typed, up },
                    talkativeness: people => talkativenessOf(lib, people),
                });
                const nobody = speakers.length ? null : await whyNobody(chat.store, point, present, rules);
                return { present, speakers, nobody };
            });
            const [first, ...waiting] = speakers;
            this.nobody = nobody ?? (this.isForUser && speakers.length === 0 ? 'Nobody is here yet. Add somebody first.' : null);
            if (this.stopped || first === undefined) {
                const why = this.stopped ? 'stopped' : present.people.length ? 'nobody_chosen' : 'nobody_present';
                response.send(withStoredMessages({ no_reply: why }, /** @type {any} */ (response)));
                return false;
            }
            body.speaker = String(first.id);
            // Goes in place of the round's first reply, where it is generated again.
            turn.after = textOr(body.node_id);
            turn.speaker = await this.#named(first.id);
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
    async #lineAbove(turn, chat, several) {
        const { store: { chats }, tree } = chat;
        const { body } = turn.request;
        const at = textOr(body.node_id);
        const greeting = at === null ? await greetingShown(chat, body.greeting) : null;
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
            else this.regenerated = at;
        }
        return async function* () {
            if (greeting) yield greeting;
            if (at === null) return;
            let passed = 0;
            for await (const message of chats.lineUp({ tree, at })) if (passed++ >= replaced) yield message;
        };
    }

    /**
     * @param {import('./chat-request.js').ChatContext} chat
     * @param {import('./held.js').Point} point
     * @returns {Promise<import('./present.js').ReplyRules>}
     */
    async #readSettings(chat, point) {
        const answers = resolveSettingsFor(chat.directories, await chatSettings(chat, point), [...AUTOMATIC_SETTINGS, ...REPLY_RULE_SETTINGS]);
        const [swipes, minimum, blocked, threshold, continues] = AUTOMATIC_SETTINGS.map(name => /** @type {any} */ (answers[name]?.value));
        const tokens = Number(continues?.target_length ?? 400);
        this.automatic = {
            swipe: swipes === true ? { minimum: Number(minimum ?? 0), blocked: Array.isArray(blocked) ? blocked.map(String) : [], threshold: Number(threshold ?? 2) } : null,
            continueTo: continues?.enabled === true && tokens > 0 ? { tokens, chatCompletions: continues.allow_chat_completions === true } : null,
        };
        return replyRulesOf(answers);
    }

    /** @param {bigint} speaker */
    async #named(speaker) {
        const id = String(speaker);
        const known = this.turns.find(turn => turn.speaker?.id === id)?.speaker;
        if (known) return known;
        const { lib } = await requestStore(this.asked);
        const { avatar, name } = /** @type {import('./present.js').Person} */ ((await presentAt(lib, null, { speaker })).speaker);
        return { id, avatar, name };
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
    async #generate(turn, generate) {
        const { request, response, entry } = turn;
        try {
            await answering.run(turn.answer, () => generate(request, /** @type {any} */ (response)));
            if (!response.writableFinished) await new Promise(resolve => response.once('finish', resolve));
            await Promise.allSettled([...entry.persists]);
            await turn.finishKept?.();
        } finally {
            closeGenerationStop(entry);
        }
        this.failed = response.failed && !this.dropped;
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
        // What the user said since comes first.
        if (this.next && !this.next.over) return null;
        const reply = entry.persisted;
        // A reply that waits for the page's tools isn't over.
        if (!reply && body.client_tools?.length) return null;
        const next = (/** @type {string} */ nextType, /** @type {string} */ speaker, /** @type {string} */ nodeId) => ({
            type: nextType,
            body: { ...Object.fromEntries(EVERY_TURN.filter(key => key in body).map(key => [key, body[key]])), speaker, node_id: nodeId },
        });
        const { swipe, continueTo } = this.automatic;
        // Not from the request: the backends put their own in place of its body.
        const speaker = turn.speaker?.id;
        if (reply && speaker) {
            // Every such reply may be unwanted, so without a page to stop it there would be no end.
            if (swipe && response.readToEnd && isUnwantedReply(reply.mes, swipe)) return next('swipe', speaker, reply.node_id);
            const added = type === 'continue' ? reply.mes.slice(before.length) : reply.mes;
            const tokens = /** @type {any} */ (reply.extra)?.text_token_count;
            const continues = continueTo && (continueTo.chatCompletions || response.getHeader('X-ST-Connection') !== 'openai');
            if (continues && added.trim().length > TOO_SHORT_TO_CONTINUE && typeof tokens === 'number' && tokens < continueTo.tokens) return next('continue', speaker, reply.node_id);
        }
        const under = reply?.node_id ?? after;
        const waited = under === null ? undefined : this.waiting.shift();
        return waited === undefined ? null : next('normal', String(waited.id), /** @type {string} */ (under));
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
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./held.js').Point} point
 * @param {import('./present.js').Present} present
 * @param {import('./present.js').ReplyRules} rules
 * @returns {Promise<string | null>} for the user; null where they'd expect no reply
 */
async function whyNobody({ lib, people }, point, present, { choosing }) {
    if (present.people.length) {
        return choosing !== CHOOSING.manual && present.people.every(({ muted }) => muted) ? 'Everyone here is muted. Unmute somebody, or choose who replies.' : null;
    }
    const listed = await presentIds(lib.store, point);
    if (!listed.length) return null;
    const known = await people.speakers(listed.map(({ id }) => id), { shown: true });
    const names = listed.flatMap(({ id }) => known.get(id)?.name || []).join(', ');
    return `${names || 'Whoever was here'} was deleted, so nobody is here to reply. Bring them back from the recycle bin, or add somebody.`;
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./present.js').Person[]} people
 * @returns {Promise<Map<bigint, number>>} without those whose card is damaged or states none
 */
async function talkativenessOf(lib, people) {
    const cards = await lib.cardsWith(people.map(person => person.id), ['extensions.talkativeness'], { shown: true });
    const stated = cards.map(each => parseFloat(each?.card.data?.extensions?.talkativeness));
    return new Map(people.flatMap((person, i) => (Number.isNaN(stated[i]) ? [] : [[person.id, stated[i]]])));
}

/**
 * Whose reply to show the prompt of where nobody is named: whoever a turn asked for now might choose, and where it would
 * choose nobody, the first who could be asked. Where the choice is partly random, a turn may choose someone else.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {any} body `ReplyAsked`
 * @returns {Promise<bigint | null>} null where nobody is present
 */
export async function likelySpeaker(chat, body) {
    const { store: { lib, chats }, tree } = chat;
    const at = textOr(body.node_id);
    const point = await pointOfReply(chat, { nodeId: at });
    const present = await presentAt(lib, point, { shown: true });
    const { people } = present;
    if (people.length < 2) return people[0]?.id ?? null;
    const rules = replyRulesOf(resolveSettingsFor(chat.directories, await chatSettings(chat, point), [...REPLY_RULE_SETTINGS]));
    const greeting = at === null ? await greetingShown(chat, body.greeting) : null;
    const up = async function* () {
        if (greeting) yield greeting;
        if (at !== null) yield* chats.lineUp({ tree, at });
    };
    const typed = body.message?.text;
    const type = textOr(body.type) ?? 'normal';
    try {
        // Generated again, a reply goes in place of the last, as a swipe of it does.
        const [first] = await nextSpeakers(type === 'regenerate' ? 'swipe' : type, present, rules, {
            said: { typed: typeof typed === 'string' ? typed : '', up },
            talkativeness: all => talkativenessOf(lib, all),
        });
        if (first) return first.id;
    } catch (error) {
        if (!(error instanceof SpeakerUnknown)) throw error;
    }
    return (people.find(person => !person.muted) ?? people[0]).id;
}

/**
 * Starts a round, which runs apart from the request that asks for it.
 * @param {ConstructorParameters<typeof Round>[0]} asked
 * @param {Generate} generate
 * @param {ConstructorParameters<typeof Round>[1]} [o]
 */
export function startRound(asked, generate, o) {
    const round = new Round(asked, o);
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

/**
 * @param {string} handle
 * @returns {Round[]} those that ended without a reply, until the user dismisses that
 */
export const failedRounds = handle => [...new Set(rounds.values())].filter(round => round.handle === handle && round.over && round.error !== null);

/** @param {Round} round and so the one that follows it */
function endAfterTurn(round) {
    if (round.over) return;
    if (round.next) endAfterTurn(round.next);
    if (round.stopped) return;
    round.stopped = true;
    round.ending.resolve();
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
