import { CARD_FIELDS, cardFieldValue } from './library-engine.js';
import { FIELD, TYPE } from './library-codes.js';
import { baseOf, mergeApart } from './draft-merge.js';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {import('@st/server-ui').User} User
 * @typedef {import('@st/character-editor/server').Ports} Ports
 */

/**
 * The character editor's ports (`@st/character-editor/server`) on the user's store.
 * @param {{ libOf: (user: User) => Promise<LibraryEngine> }} options
 * @returns {Ports}
 */
export function characterEditorPorts({ libOf }) {
    const optional = (/** @type {bigint | null} */ id) => (id === null ? null : String(id));
    return {
        async readCard(user, avatar) {
            const entity = await (await libOf(user)).entity(TYPE.character, avatar);
            if (!entity) return null;
            const values = Object.fromEntries(Object.entries(CARD_FIELDS).map(([field, spec]) =>
                [field, cardFieldValue(spec, entity.values.find(v => v.field === spec.code))]));
            const name = entity.values.find(v => v.field === FIELD.name)?.text ?? '';
            return { name, values: /** @type {any} */ (values) };
        },
        async edit(who, avatar, field, decide) {
            const lib = await libOf(who.user);
            const actor = { user: who.user.handle, session: who.session };
            const written = await lib.editCardField(avatar, field, decide, actor);
            if (written === 'missing' || 'refused' in written) return written;
            return { ...written, change: optional(written.change), previous: optional(written.previous) };
        },
        async around(user, avatar, field, to, from) {
            return (await libOf(user)).cardFieldChange(avatar, field, BigInt(to), BigInt(from));
        },
        baseOf: (text, changes) => baseOf(text, changes),
        mergeApart,
    };
}
