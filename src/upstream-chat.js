/**
 * Chats in upstream's form: a header with `chat_metadata`, then a message for each line with its `swipes`.
 */
import { BACKGROUND_NAME } from '../packages/features/backgrounds/settings.js';
import { PERSONA } from '../packages/features/personas/settings.js';
import { backgroundOfCss, cssOfBackground } from './upstream-chat-metadata.js';
import { heldValue, storedForm } from './chat-engine.js';
import {
    FACT,
    LOREBOOK,
    NOTE,
    PRESENT,
    STATEMENT,
    TIMED,
    linkedLorebook,
    lorebookKey,
    lorebookValue,
    presentJson,
    presentKey,
    statementKey,
} from './held.js';
import { FIELD, TYPE } from './library-codes.js';
import { notesOfUpstream, upstreamOfNotes } from './notes.js';
import { presentIds } from './present.js';
import { singles, singlesOf } from './settings-cascade.js';
import { idIn } from './settings-reads.js';
import { linkedBy } from './world-info/lorebooks-at.js';

/**
 * @typedef {import('./user-stores.js').UserStore} UserStore
 * @typedef {import('./held.js').Point} Point
 * @typedef {Record<string, any>} UpstreamMessage
 */

/** Keys of upstream's metadata that only say something about its own files and state. */
const DROPPED = Object.freeze(['variables', 'integrity', 'main_chat', 'chat_id_hash', 'tainted', 'lastInContextMessageId', 'timedWorldInfo']);
const SWIPE_FIELDS = Object.freeze(['swipes', 'swipe_id', 'swipe_info', 'swipe_speaker_default']);
const AVATAR_FIELDS = Object.freeze(['original_avatar', 'force_avatar']);
const NOBODYS = new Set(['narrator', 'comment']);

/**
 * @param {unknown} reference `original_avatar`, or `force_avatar`: a file or a thumbnail's URL
 * @returns {string | null} the image's file name
 */
function avatarFile(reference) {
    if (typeof reference !== 'string' || reference === '') return null;
    const url = URL.canParse(reference, 'http://st') ? new URL(reference, 'http://st') : null;
    const file = url?.searchParams.get('file');
    if (file) return file;
    const name = reference.split(/[?#]/)[0].split('/').at(-1) ?? '';
    try {
        return decodeURIComponent(name);
    } catch {
        return name;
    }
}

/** @param {UpstreamMessage} message */
const avatarOf = message => avatarFile(message.original_avatar) ?? avatarFile(message.force_avatar);

/**
 * @param {UpstreamMessage} message
 * @returns {{ alternatives: UpstreamMessage[], selected: number }} what it says in each swipe
 */
function alternativesOf(message) {
    const plain = Object.fromEntries(Object.entries(message).filter(([key]) => !SWIPE_FIELDS.includes(key)));
    const chosen = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const infos = Array.isArray(message.swipe_info) ? message.swipe_info : [];
    const swipes = (Array.isArray(message.swipes) ? message.swipes : [])
        .map((/** @type {unknown} */ text, /** @type {number} */ i) => ({ text: i === chosen && typeof message.mes === 'string' ? message.mes : text, info: infos[i], isChosen: i === chosen }))
        .filter((/** @type {{ text: unknown }} */ { text }) => typeof text === 'string');
    if (!swipes.length) return { alternatives: [plain], selected: 0 };
    const alternatives = swipes.map(({ text, info }) => {
        const { send_date, extra, gen_started, gen_finished } = info && typeof info === 'object' ? info : {};
        const own = Object.fromEntries(Object.entries({ send_date, gen_started, gen_finished }).filter(([, value]) => value !== undefined));
        return { ...plain, ...own, mes: text, extra: { ...plain.extra, ...(extra && typeof extra === 'object' ? extra : {}) } };
    });
    return { alternatives, selected: Math.max(0, swipes.findIndex(({ isChosen }) => isChosen)) };
}

/**
 * @param {UserStore} store
 * @param {bigint[]} present
 * @param {UpstreamMessage[]} messages
 * @param {bigint | null} persona whom the user plays by the chat's metadata
 * @returns {Promise<(message: UpstreamMessage) => string>} who speaks in one
 */
async function speakersOf({ lib, people }, present, messages, persona) {
    const avatars = [...new Set(messages.flatMap((message) => avatarOf(message) ?? []))];
    const ids = avatars.length ? await lib.ids(TYPE.character, avatars) : [];
    const byAvatar = new Map(avatars.map((avatar, i) => [avatar, ids[i]]));
    const named = await people.speakers([...present, ...(persona === null ? [] : [persona])], { shown: true });
    const text = (/** @type {bigint | null | undefined} */ id, /** @type {string} */ otherwise) => (id === null || id === undefined ? otherwise : String(id));
    return (message) => {
        const avatar = avatarOf(message);
        if (message.is_user) {
            const played = avatar === null ? null : byAvatar.get(avatar);
            return text(played ?? (persona !== null && named.get(persona)?.name === message.name ? persona : null), 'nobody');
        }
        if (NOBODYS.has(message.extra?.type) || Array.isArray(message.extra?.tool_invocations)) return 'nobody';
        if (avatar !== null) return text(byAvatar.get(avatar), 'unknown');
        // Upstream names the speaker by picture except where the chat is one character's.
        return text(present.length === 1 ? present[0] : present.find(id => named.get(id)?.name === message.name), 'unknown');
    };
}

/**
 * @param {UserStore} store
 * @param {bigint[]} present
 * @param {unknown} given `chat_metadata`
 * @returns {Promise<{ set: Record<string, unknown>, persona: bigint | null }>} what the chat's end holds
 */
async function heldOfMetadata({ lib }, present, given) {
    const {
        custom_background: css,
        persona: avatar,
        world_info: lorebook,
        ...others
    } = /** @type {Record<string, any>} */ (given && typeof given === 'object' ? given : {});
    for (const key of DROPPED) delete others[key];
    const { metadata, notes } = notesOfUpstream(others);
    const [persona] = typeof avatar === 'string' && avatar !== '' ? await lib.ids(TYPE.character, [avatar]) : [null];
    const own = async () => (await linkedBy(lib, present)).flat();
    const book = typeof lorebook === 'string' && lorebook !== '' ? await lib.books.find(lorebook, await own()) : null;
    const statements = singles({ [BACKGROUND_NAME.name]: backgroundOfCss(css) ?? undefined, [PERSONA.name]: persona === null ? undefined : String(persona) });
    return {
        persona,
        set: {
            ...metadata,
            ...Object.fromEntries(Object.entries(notes).map(([id, note]) => [`${NOTE}${id}`, note])),
            ...Object.fromEntries(statements.map(statement => [statementKey(statement), statement])),
            ...(book ? { [lorebookKey(book.id)]: lorebookValue(book.id) } : {}),
        },
    };
}

/**
 * @param {{ contents: UpstreamMessage[], selected: number }[]} line
 * @returns {Map<bigint, { first: number, last: number }>} by who speaks in it, not played by the user, in the order they do
 */
function spokenIn(line) {
    /** @type {Map<bigint, { first: number, last: number }>} */
    const spoken = new Map();
    for (const [i, { contents, selected }] of line.entries()) {
        const { speaker, is_user: isUser } = contents[selected];
        const id = isUser ? null : idIn(speaker);
        if (id !== null) spoken.set(id, { first: spoken.get(id)?.first ?? i, last: i });
    }
    return spoken;
}

/**
 * Stores a chat as a line from a start. Who speaks in it without being present there is from their first message to
 * their last.
 * @param {UserStore} store
 * @param {object} p
 * @param {bigint} [p.tree] the start
 * @param {bigint} [p.near] instead of `tree`: the start, unless only others than those present there speak; then the one
 *   with whoever does first
 * @param {bigint} [p.character] as `near`: the start with them
 * @param {Record<string, any> | null} p.header
 * @param {UpstreamMessage[]} p.messages
 * @param {string | null} p.name of the bookmark at its end; null for none
 * @param {import('./chat-engine.js').Actor} p.actor
 * @returns {Promise<{ ok: true, made: boolean, tree: bigint, bookmark: bigint | null, node_ids: string[] } | { ok: false, reason: string }>}
 *   `made`: false if all of it was there already
 */
export async function importUpstreamChat(
    store,
    { tree: given, near, character: owner, header, messages, name, actor },
) {
    const start =
        given ??
        near ??
        (await store.chats.start({ people: owner === undefined ? [] : [{ character: owner }], actor })).tree;
    const around = (await presentIds(store.lib.store, { tree: start, at: null })).map(({ id }) => id);
    const { set, persona } = await heldOfMetadata(store, around, header?.chat_metadata);
    const speakerOf = await speakersOf(store, around, messages, persona);
    const line = messages.map((message) => {
        const { alternatives, selected } = alternativesOf(message);
        const contents = alternatives.map((alternative) => {
            const content = { ...alternative, speaker: speakerOf(alternative) };
            for (const field of AVATAR_FIELDS) delete content[field];
            return storedForm(content);
        });
        return { contents, selected, changes: /** @type {import('./chat-engine.js').StateOp[]} */ ([]) };
    });

    const spoken = spokenIn(line);
    const [firstToSpeak] = spoken.keys();
    const fits = given !== undefined || firstToSpeak === undefined || around.some((id) => spoken.has(id));
    const there = fits ? around : [firstToSpeak];
    for (const [character, { first, last }] of spoken) {
        if (there.includes(character)) continue;
        there.push(character);
        line[first].changes.push({ key: presentKey(character), value: JSON.parse(presentJson(there.length - 1)) });
        line[last + 1]?.changes.push({ key: presentKey(character) });
    }

    line.at(-1)?.changes.push(...Object.entries(set).map(([key, value]) => ({ key, value })));
    const tree = !line.length && Object.keys(set).length
        ? (await store.chats.start({ people: [], set: { ...await store.chats.held(start, null), ...set }, actor })).tree
        : fits ? start : (await store.chats.start({ people: [{ character: firstToSpeak }], actor })).tree;
    const imported = await store.chats.importLine({ tree, name, messages: line, actor });
    return imported.ok ? { ...imported, tree } : imported;
}

/**
 * @param {UserStore} store
 * @param {Record<string, string>} state what the point holds, as stored
 * @returns {Promise<Record<string, unknown>>} `chat_metadata`
 */
async function metadataOf({ lib }, state) {
    /** @type {Record<string, unknown>} */
    const metadata = {};
    /** @type {Record<string, any>} */
    const notes = {};
    const statements = [];
    const books = [];
    for (const [key, text] of Object.entries(state)) {
        const book = linkedLorebook(text);
        if (key.startsWith(LOREBOOK)) books.push(...(book === null ? [] : [book]));
        else if (key.startsWith(NOTE)) notes[key.slice(NOTE.length)] = heldValue(text);
        else if (key.startsWith(STATEMENT)) statements.push(/** @type {any} */ (heldValue(text)));
        else if (![PRESENT, FACT, TIMED].some(prefix => key.startsWith(prefix))) metadata[key] = heldValue(text);
    }
    const stated = singlesOf({ statements });
    const persona = idIn(stated[PERSONA.name]);
    const [avatar] = persona === null ? [null] : await lib.store.libraryKeys([persona]);
    const background = stated[BACKGROUND_NAME.name];
    // Upstream's chats have one lorebook.
    const [book] = books.length ? await lib.entities([books[0]], { fields: [FIELD.name], lists: [] }) : [null];
    const lorebook = book?.values.find((/** @type {{ field: unknown }} */ { field }) => field === FIELD.name)?.text;
    return {
        ...metadata,
        ...upstreamOfNotes(notes),
        ...(avatar ? { persona: avatar.key } : {}),
        ...(typeof background === 'string' && background !== '' ? { custom_background: cssOfBackground(background) } : {}),
        ...(lorebook ? { world_info: lorebook } : {}),
    };
}

/**
 * @param {UserStore} store
 * @param {Point} point
 * @returns {Promise<Record<string, any>[] | null>} the header, then the messages up to the point; null without such a
 *   point
 */
export async function upstreamChat(store, { tree, at }) {
    const { lib, chats, people } = store;
    const [end] = at === null ? [null] : await chats.externalIds([at]);
    const loaded = await chats.load({ tree, at: end });
    if (!loaded) return null;
    const present = await presentIds(lib.store, { tree, at });
    const speakers = await people.speakers([...new Set([...present.map(({ id }) => id), ...loaded.messages.flatMap(({ speaker }) => idIn(speaker) ?? [])])], { shown: true });
    const lines = [];
    for (const { node_id: nodeId, ...message } of loaded.messages) {
        const { name, is_user: isUser, is_system: isSystem, send_date: date, mes, extra = {}, speaker, title, gen_started: started, gen_finished: finished } = message;
        const kept = { ...extra };
        delete kept.branches;
        const avatar = speakers.get(idIn(speaker) ?? -1n)?.avatar;
        const found = await chats.swipes({ node_id: nodeId });
        const swipes = found && found.swipes.length > 1 ? {
            swipe_id: found.selected,
            swipes: found.swipes.map(swipe => swipe.mes),
            swipe_info: found.swipes.map(swipe => ({ send_date: swipe.send_date, extra: swipe.extra })),
        } : {};
        const picture = avatar && (isUser || present.length !== 1 || String(present[0].id) !== speaker)
            ? { ...(isUser ? {} : { original_avatar: avatar }), force_avatar: `/thumbnail?type=${isUser ? 'persona' : 'avatar'}&file=${encodeURIComponent(avatar)}` }
            : {};
        lines.push(Object.fromEntries(Object.entries({
            name, is_user: isUser, is_system: isSystem, send_date: date, mes, extra: kept, title, gen_started: started, gen_finished: finished, ...picture, ...swipes,
        }).filter(([, value]) => value !== undefined)));
    }
    const user = loaded.messages.findLast(message => message.is_user)?.name ?? 'User';
    return [{ user_name: user, character_name: present.map(({ id }) => speakers.get(id)?.name ?? '').join(', '), chat_metadata: await metadataOf(store, Object.fromEntries(await chats.stateMap(tree, at))) }, ...lines];
}
