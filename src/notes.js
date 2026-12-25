/**
 * Notes: texts a point in a history puts into its prompts (`note:<id>`), the author's note being the one with id `author`.
 * Upstream keeps them in chat metadata, as one author's note and as script injections.
 */
import { AUTHORS_NOTE, NOTE, heldUnder } from './held.js';
import { extension_prompt_roles, extension_prompt_types } from './prompt/injections.js';

const MAX_LENGTH = 1_000_000;

/** @type {Readonly<Record<string, number>>} */
const POSITIONS = Object.freeze({
    before: extension_prompt_types.BEFORE_PROMPT,
    after: extension_prompt_types.IN_PROMPT,
    chat: extension_prompt_types.IN_CHAT,
    none: extension_prompt_types.NONE,
});

/** @type {Readonly<Record<string, number>>} */
const ROLES = Object.freeze({
    system: extension_prompt_roles.SYSTEM,
    user: extension_prompt_roles.USER,
    assistant: extension_prompt_roles.ASSISTANT,
});

/**
 * @typedef {object} Note
 * @property {string} text
 * @property {'before' | 'after' | 'chat' | 'none'} position around the main prompt, among the messages, or only scanned
 * @property {number} depth messages from the end, for `chat`
 * @property {'system' | 'user' | 'assistant'} role
 * @property {boolean} scan whether lorebook keys look in it
 * @property {number} every user messages from one insertion to the next; 1: always, 0: never
 * @property {boolean} [off]
 * @property {string} [filter] STscript that decides whether an imported injection applies. The server can't run it, so
 *   such a note isn't sent; it is kept for export.
 */

/** @type {Readonly<Note>} */
const DEFAULTS = Object.freeze({ text: '', position: 'after', depth: 4, role: 'system', scan: false, every: 1 });

/**
 * Upstream's settings of the author's note: `extension_settings.note`
 * @typedef {object} DefaultNote
 * @property {string} [default]
 * @property {number} [defaultDepth]
 * @property {number} [defaultInterval]
 * @property {number} [defaultPosition]
 * @property {number} [defaultRole]
 * @property {boolean} [allowWIScan]
 * @property {{ name: string, prompt: string, useChara: boolean, position?: number }[]} [chara] by avatar
 */

/** How a character's own note goes with the author's note, by its `position`; any other replaces it. */
const BEFORE_AUTHORS = 1;
const AFTER_AUTHORS = 2;

/**
 * @param {Readonly<Record<string, number>>} names
 * @param {unknown} value
 */
const nameOf = (names, value) => Object.keys(names).find(name => names[name] === value);

/** @param {Record<string, unknown>} fields */
const stated = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null));

/**
 * @param {unknown} value
 * @returns {string | null} why it can't be a note; every field may be left out
 */
export function noteRefusal(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'a note is an object';
    const { text, position, depth, role, scan, every, off } = /** @type {Record<string, unknown>} */ (value);
    const whole = (/** @type {unknown} */ n) => n === undefined || (Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0);
    const flag = (/** @type {unknown} */ f) => f === undefined || typeof f === 'boolean';
    if (text !== undefined && typeof text !== 'string') return 'a note\'s text is a string';
    if (typeof text === 'string' && text.length > MAX_LENGTH) return 'the note is too long';
    if (position !== undefined && !Object.hasOwn(POSITIONS, String(position))) return `a note's position is one of ${Object.keys(POSITIONS).join(', ')}`;
    if (role !== undefined && !Object.hasOwn(ROLES, String(role))) return `a note's role is one of ${Object.keys(ROLES).join(', ')}`;
    if (!whole(depth) || !whole(every)) return 'a note\'s depth and every are whole numbers from 0';
    if (!flag(scan) || !flag(off)) return 'a note\'s scan and off are true or false';
    return null;
}

/**
 * @param {any} store the engine's
 * @param {import('./held.js').Point} point
 * @returns {Promise<Record<string, Partial<Note>>>} by note id, those stated first coming first
 */
export async function notesHeld(store, point) {
    const held = await heldUnder(store, point, NOTE);
    return Object.fromEntries(held.reverse().map(({ field, json }) => [field.slice(NOTE.length), JSON.parse(json)]));
}

/**
 * @param {DefaultNote} settings
 * @returns {Note}
 */
function defaultNote({ default: text, defaultDepth, defaultInterval, defaultPosition, defaultRole, allowWIScan }) {
    return {
        ...DEFAULTS, position: 'chat',
        ...stated({ text, depth: defaultDepth, every: defaultInterval, position: nameOf(POSITIONS, defaultPosition), role: nameOf(ROLES, defaultRole), scan: allowWIScan }),
    };
}

/**
 * @param {Note} note
 * @param {number} written user messages in the chat
 */
const isDue = ({ every, off, filter }, written) => !off && !filter && every > 0 && (every === 1 || (written > 0 && written % every === 0));

/**
 * @typedef {object} NotesInPrompt
 * @property {import('./prompt/injections.js').Injection | null} authorsNote null when it isn't due; it may have no text,
 *   and lorebook entries still go around it
 * @property {import('./prompt/injections.js').Injections} injections the other notes, by prompt key
 * @property {string[]} scanned texts lorebook keys look in
 */

/**
 * @param {Record<string, Partial<Note>>} notes from `notesHeld`
 * @param {object} of
 * @param {DefaultNote} of.defaults
 * @param {{ is_user?: boolean }[]} of.chat
 * @param {string | null} [of.avatar] whose own note goes with the author's note
 * @returns {NotesInPrompt}
 */
export function notesInPrompt(notes, { defaults, chat, avatar = null }) {
    const written = chat.filter(message => message.is_user).length;
    const injection = (/** @type {Note} */ { text, position, depth, role, scan }) => ({ value: text, position: POSITIONS[position], depth, scan, role: ROLES[role] });

    const { [AUTHORS_NOTE]: held, ...others } = notes;
    const authors = { ...defaultNote(defaults), ...held };
    const own = avatar === null ? undefined : defaults.chara?.find(each => each.name === avatar && each.useChara);
    if (own) {
        if (own.position === BEFORE_AUTHORS) authors.text = `${own.prompt}\n${authors.text}`;
        else if (own.position === AFTER_AUTHORS) authors.text = `${authors.text}\n${own.prompt}`;
        else authors.text = own.prompt;
    }
    const authorsNote = isDue(authors, written) ? injection(authors) : null;
    const injections = Object.fromEntries(Object.entries(others).flatMap(([id, partial]) => {
        const note = { ...DEFAULTS, ...partial };
        return note.text !== '' && isDue(note, written) ? [[`note:${id}`, injection(note)]] : [];
    }));
    const sent = [...(authorsNote ? [authorsNote] : []), ...Object.values(injections)];
    return { authorsNote, injections, scanned: sent.filter(({ scan, value }) => scan && value !== '').map(({ value }) => value) };
}

const UPSTREAM_NOTE = Object.freeze({ text: 'note_prompt', every: 'note_interval', depth: 'note_depth', position: 'note_position', role: 'note_role' });
const UPSTREAM_INJECTIONS = 'script_injects';

/**
 * Takes the notes out of upstream's chat metadata.
 * @param {Record<string, any>} metadata
 * @returns {{ metadata: Record<string, any>, notes: Record<string, Partial<Note>> }}
 */
export function notesOfUpstream(metadata) {
    const { [UPSTREAM_INJECTIONS]: injects, ...rest } = metadata;
    /** @type {Record<string, any>} */
    const said = {};
    for (const [field, key] of Object.entries(UPSTREAM_NOTE)) {
        said[field] = rest[key];
        delete rest[key];
    }
    /** @type {Record<string, Partial<Note>>} */
    const notes = {};
    const keep = (/** @type {string} */ id, /** @type {Partial<Note>} */ note) => {
        if (Object.keys(note).length && noteRefusal(note) === null) notes[id] = note;
    };
    keep(AUTHORS_NOTE, stated({ ...said, position: nameOf(POSITIONS, said.position), role: nameOf(ROLES, said.role) }));
    for (const [id, inject] of Object.entries(injects && typeof injects === 'object' ? injects : {})) {
        if (!inject || typeof inject.value !== 'string' || inject.value === '') continue;
        // An injection of upstream's may have the id that is our author's note's.
        keep(id === AUTHORS_NOTE ? `${id}_` : id, stated({
            text: inject.value, position: nameOf(POSITIONS, inject.position), depth: inject.depth, role: nameOf(ROLES, inject.role), scan: inject.scan === true,
            filter: typeof inject.filter === 'string' && inject.filter.trim() !== '' ? inject.filter : undefined,
        }));
    }
    return { metadata: rest, notes };
}

/**
 * Upstream's chat metadata for notes. An injection has no place there for `every` and `off`, so one that is off is left out.
 * @param {Record<string, Partial<Note>>} notes
 * @returns {Record<string, any>}
 */
export function upstreamOfNotes(notes) {
    const { [AUTHORS_NOTE]: authors, ...others } = notes;
    const injects = Object.entries(others).filter(([, { off }]) => !off).map(([id, partial]) => {
        const { text, position, depth, role, scan, filter } = { ...DEFAULTS, ...partial };
        return [id, { value: text, position: POSITIONS[position], depth, scan, role: ROLES[role], filter: filter ?? null }];
    });
    return {
        ...stated({
            [UPSTREAM_NOTE.text]: authors?.text,
            [UPSTREAM_NOTE.every]: authors?.off ? 0 : authors?.every,
            [UPSTREAM_NOTE.depth]: authors?.depth,
            [UPSTREAM_NOTE.position]: authors?.position && POSITIONS[authors.position],
            [UPSTREAM_NOTE.role]: authors?.role && ROLES[authors.role],
        }),
        ...(injects.length ? { [UPSTREAM_INJECTIONS]: Object.fromEntries(injects) } : {}),
    };
}
