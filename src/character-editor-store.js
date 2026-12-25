import { CARD_FIELDS, cardFieldValue } from './library-engine.js';
import { FIELD } from './library-codes.js';
import { idIn } from './settings-reads.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { greetingOperation, hashGreetingText } from './greeting-ops.js';
import { readTabAside, writeTabAside } from './tab-states.js';
import { greetingOfKey } from '@st/character-editor/protocol';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {import('@st/server-ui').User} User
 * @typedef {import('@st/character-editor/server').Ports} Ports
 * @typedef {import('./world-info-engine.js').Actor} Actor
 */

/**
 * Greeting operations the character editor needs beyond the store: writes that notify pages, and the tab view setting
 * `char_info/greeting`.
 * @typedef {object} GreetingPorts
 * @property {(user: User, actor: Actor, character: string, id: number,
 *   edit: (current: string) => { value: string } | { refused: string }) =>
 *   ReturnType<LibraryEngine['writeGreeting']>} write `writeGreeting` in src/endpoints/characters.js
 * @property {Ports['changeGreetings']} change
 * @property {Ports['shownGreeting']} shown
 * @property {(context: import('@st/server-ui').ActionContext, character: string, id: number, order: number) =>
 *   Promise<unknown>} show `showEditorGreeting` in src/tab-views.js
 */

// Tab aside key (`writeTabAside`) for the image of the character being created.
const NEW_IMAGE = 'characterEditor.image';

/**
 * Ports for `@st/character-editor/server` backed by the user's store.
 * @param {{ libOf: (user: User) => Promise<LibraryEngine>, greetings: GreetingPorts }} options
 * @returns {Ports}
 */
export function characterEditorPorts({ libOf, greetings }) {
    const optional = (/** @type {bigint | null} */ id) => (id === null ? null : String(id));
    return {
        async readCard(user, character) {
            const lib = await libOf(user);
            const id = idIn(character);
            const entity = id === null ? null : await lib.character(id);
            if (!entity) return null;
            const values = Object.fromEntries(Object.entries(CARD_FIELDS).map(([field, spec]) =>
                [field, cardFieldValue(spec, entity.values.find(v => v.field === spec.code))]));
            const name = entity.values.find(v => v.field === FIELD.name)?.text ?? '';
            const [linked] = await lib.cardWorlds([entity.id]);
            const lorebook = linked?.book ? { id: String(linked.book), name: linked.world } : null;
            return { avatar: entity.key, name, values: /** @type {any} */ (values), fav: Boolean(entity.fav), lorebook };
        },
        async edit(who, character, part, decide) {
            const lib = await libOf(who.user);
            const actor = { user: who.user.handle, session: who.session };
            const greeting = greetingOfKey(part);
            const written = greeting === null
                ? await lib.editCardField(BigInt(character), part, decide, actor)
                : await greetings.write(who.user, actor, character, greeting,
                    /** @type {(current: string) => { value: string } | { refused: string }} */ (decide));
            if (typeof written === 'string' || !('change' in written)) return written;
            const { change, previous, value } = written;
            const made = { change: optional(change), previous: optional(previous), value };
            return 'before' in written ? { ...made, before: written.before ?? null } : made;
        },
        async around(user, character, part, to, from) {
            const lib = await libOf(user);
            const greeting = greetingOfKey(part);
            if (greeting === null) return lib.cardFieldChange(BigInt(character), part, BigInt(to), BigInt(from));
            return lib.greetingChange(BigInt(character), greeting, BigInt(to), BigInt(from));
        },
        async readGreetings(user, character) {
            const lib = await libOf(user);
            const id = idIn(character);
            if (id === null || await lib.character(id, { fields: [], lists: [] }) === null) return null;
            const model = await lib.greetingModel(id);
            const list = model.greetings.map(({ id, text }) => ({ id, text, hash: hashGreetingText(text) }));
            return { list, defaultId: model.defaultId };
        },
        shownGreeting: greetings.shown,
        async showGreeting(context, character, id, hash, order) {
            const greeting = await (await libOf(context.user)).readGreeting(BigInt(character), id);
            if (greeting === null || hashGreetingText(greeting.text) !== hash) return false;
            await greetings.show(context, character, id, order);
            return true;
        },
        changeGreetings: greetings.change,
        baseOf: (text, changes) => baseOf(text, changes),
        mergeApart,
        changeGreetingList(list, change) {
            const result = greetingOperation(change)(list);
            if (!result.ok) return { ok: false, reason: result.reason, ...(Number.isInteger(result.sameId) ? { sameId: result.sameId } : {}) };
            return { ok: true, list: result.model, ...(Number.isInteger(result.id) ? { id: result.id } : {}) };
        },
        hashGreeting: hashGreetingText,
        readImage: async (user, session) => /** @type {string | null} */ (await readTabAside(await libOf(user), session, NEW_IMAGE)),
        writeImage: async (user, session, image) => writeTabAside(await libOf(user), session, NEW_IMAGE, image),
    };
}
