import { CARD_FIELDS, cardFieldValue } from './library-engine.js';
import { FIELD, TYPE } from './library-codes.js';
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
 * What the character editor's greetings need beyond the store: the writes that tell the pages of an edit, and the
 * tab's view setting `char_info/greeting`.
 * @typedef {object} GreetingPorts
 * @property {(user: User, actor: Actor, avatar: string, id: number,
 *   edit: (current: string) => { value: string } | { refused: string }) =>
 *   ReturnType<LibraryEngine['writeGreeting']>} write `writeGreeting` of src/endpoints/characters.js
 * @property {Ports['changeGreetings']} change
 * @property {Ports['shownGreeting']} shown
 * @property {(context: import('@st/server-ui').ActionContext, avatar: string, id: number, order: number) =>
 *   Promise<unknown>} show `showEditorGreeting` of src/tab-views.js
 */

// The name the tab's new character's image is kept by, in the tab's aside (`writeTabAside`).
const NEW_IMAGE = 'characterEditor.image';

/**
 * The character editor's ports (`@st/character-editor/server`) on the user's store.
 * @param {{ libOf: (user: User) => Promise<LibraryEngine>, greetings: GreetingPorts }} options
 * @returns {Ports}
 */
export function characterEditorPorts({ libOf, greetings }) {
    const optional = (/** @type {bigint | null} */ id) => (id === null ? null : String(id));
    return {
        async readCard(user, avatar) {
            const lib = await libOf(user);
            const entity = await lib.entity(TYPE.character, avatar);
            if (!entity) return null;
            const values = Object.fromEntries(Object.entries(CARD_FIELDS).map(([field, spec]) =>
                [field, cardFieldValue(spec, entity.values.find(v => v.field === spec.code))]));
            const name = entity.values.find(v => v.field === FIELD.name)?.text ?? '';
            const [linked] = await lib.cardWorlds([avatar]);
            const world = typeof linked?.world === 'string' && linked.world !== '' ? linked.world : null;
            const book = Boolean(linked?.book);
            return { name, values: /** @type {any} */ (values), fav: Boolean(entity.fav), world, book };
        },
        async edit(who, avatar, part, decide) {
            const lib = await libOf(who.user);
            const actor = { user: who.user.handle, session: who.session };
            const greeting = greetingOfKey(part);
            const written = greeting === null
                ? await lib.editCardField(avatar, part, decide, actor)
                : await greetings.write(who.user, actor, avatar, greeting,
                    /** @type {(current: string) => { value: string } | { refused: string }} */ (decide));
            if (typeof written === 'string' || !('change' in written)) return written;
            const { change, previous, value } = written;
            const made = { change: optional(change), previous: optional(previous), value };
            return 'before' in written ? { ...made, before: written.before ?? null } : made;
        },
        async around(user, avatar, part, to, from) {
            const lib = await libOf(user);
            const greeting = greetingOfKey(part);
            if (greeting === null) return lib.cardFieldChange(avatar, part, BigInt(to), BigInt(from));
            return lib.greetingChange(avatar, greeting, BigInt(to), BigInt(from));
        },
        async readGreetings(user, avatar) {
            const lib = await libOf(user);
            const entity = await lib.entity(TYPE.character, avatar);
            if (!entity) return null;
            const model = await lib.greetingModel(avatar);
            const list = model.greetings.map(({ id, text }) => ({ id, text, hash: hashGreetingText(text) }));
            return { list, defaultId: model.defaultId };
        },
        shownGreeting: greetings.shown,
        async showGreeting(context, avatar, id, hash, order) {
            const greeting = await (await libOf(context.user)).readGreeting(avatar, id);
            if (greeting === null || hashGreetingText(greeting.text) !== hash) return false;
            await greetings.show(context, avatar, id, order);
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
