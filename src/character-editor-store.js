import fs from 'node:fs';

import { CARD_FIELDS, cardFieldValue } from './library-engine.js';
import { PNG_SIGNATURE, cardImage } from './card-image.js';
import { SOURCE_KEYS, cardSource } from './card-source.js';
import { charaFormatData, omitFavField } from './character-card-normalize.js';
import { nativeCardMime } from './character-card-parser.js';
import { GREETING_DEFAULT_POSITION_KEY, greetingsModelToCardFields } from './greeting-list.js';
import { FIELD } from './library-codes.js';
import { idIn } from './settings-reads.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { greetingOperation, hashGreetingText } from './greeting-ops.js';
import { readTabAside, writeTabAside } from './tab-states.js';
import { thumbnailsOf } from './thumbnail-urls.js';
import { setAtPath } from './hash-utils.js';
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
 * What of the editor isn't in the character's own record.
 * @typedef {object} ElsewherePorts
 * @property {(user: User, o: { card: string, fav: boolean, image: Buffer | null, crop: import('@st/character-editor/protocol').Crop | null }) =>
 *   Promise<bigint | { refused: string }>} makeCharacter `makeCharacter` in src/endpoints/characters.js
 * @property {(user: User, tab: import('@st/server-ui').ViewContext | null, character: bigint) =>
 *   Promise<import('@st/character-editor/protocol').Counts>} counts
 * @property {Ports['names']} names
 * @property {Ports['shownTab']} shownTab
 * @property {Ports['showTab']} showTab
 */

/**
 * @param {import('@st/character-editor/server').NewCharacter} made
 * @returns {string} its card, as JSON
 */
function cardOf(made) {
    const { greetings, defaultId, values } = made;
    const defaultAt = greetings.findIndex(({ id }) => id === defaultId);
    const { firstMes, alternateGreetings, greetingDefaultPosition } = greetingsModelToCardFields({
        greetings: greetings.map(({ text }) => text),
        defaultIndex: defaultAt < 0 ? null : defaultAt,
    });
    const { depth_prompt, ...fields } = values;
    const card = charaFormatData({
        ...fields,
        ch_name: made.name,
        depth_prompt_prompt: depth_prompt,
        first_mes: firstMes,
        alternate_greetings: alternateGreetings,
        world: made.world ?? '',
    });
    if (typeof values.talkativeness === 'number') {
        card.talkativeness = values.talkativeness;
        setAtPath(card, 'data.extensions.talkativeness', values.talkativeness);
    }
    if (greetingDefaultPosition !== null) setAtPath(card, `data.extensions.${GREETING_DEFAULT_POSITION_KEY}`, greetingDefaultPosition);
    card.create_date = new Date().toISOString();
    omitFavField(card);
    return JSON.stringify(card);
}

/**
 * Ports for `@st/character-editor/server` backed by the user's store.
 * @param {{ libOf: (user: User) => Promise<LibraryEngine>, greetings: GreetingPorts, elsewhere: ElsewherePorts }} options
 * @returns {Ports}
 */
export function characterEditorPorts({ libOf, greetings, elsewhere }) {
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
            const [[linked], extraBooks, [source]] = await Promise.all([
                lib.cardWorlds([entity.id]), lib.extraLinksOf(entity), lib.cardsWith([entity.id], SOURCE_KEYS),
            ]);
            const { thumbnail, thumbnail_still: still } = thumbnailsOf(entity, 'avatar');
            return {
                picture: thumbnail === null ? null : { images: [{ url: thumbnail, still }], collage: false },
                name,
                values: /** @type {any} */ (values),
                fav: Boolean(entity.fav),
                lorebook: linked?.book ? { id: String(linked.book), name: String(linked.world) } : null,
                extraBooks: extraBooks.map(book => ({ id: String(book.id), name: book.name })),
                hasSource: cardSource(source?.card) !== null,
            };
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
        async imageOf({ path, name }) {
            const bytes = await fs.promises.readFile(path);
            const given = bytes.subarray(0, 8).equals(PNG_SIGNATURE) ? 'image/png' : nativeCardMime(bytes);
            try {
                const image = given ? bytes : await cardImage(bytes);
                return `data:${given ?? 'image/png'};base64,${image.toString('base64')}`;
            } catch (error) {
                console.warn('[character editor] unreadable image:', error);
                return { refused: `${name} can't be read as an image.` };
            }
        },
        async create({ user }, made, image) {
            const lib = await libOf(user);
            const character = await elsewhere.makeCharacter(user, {
                card: cardOf(made),
                fav: made.fav,
                image: image === null ? null : Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'),
                crop: made.crop,
            });
            if (typeof character !== 'bigint') return character;
            const missing = { tags: 0, lorebooks: /** @type {any[]} */ ([]) };
            for (const tag of made.tags) {
                const { assigned } = await lib.tags.assign(character, tag);
                const isPublic = made.tagUses?.[tag];
                if (assigned === null) missing.tags++;
                else if (isPublic !== undefined) await lib.tags.setUse(character, assigned, isPublic);
            }
            const found = await Promise.all(made.extraBooks.map(book => lib.books.find(book)));
            const books = found.flatMap(book => (book ? [book.id] : []));
            if (books.length > 0) await lib.extraLinks(character, 'set', books);
            const isMainMissing = made.world !== null && !(await lib.cardWorlds([character]))[0]?.book;
            missing.lorebooks = [...(isMainMissing ? [made.world] : []), ...made.extraBooks.filter((_, i) => found[i] === null)];
            return { character: String(character), missing };
        },
        async counts(user, tab, character) {
            const id = BigInt(character);
            return await (await libOf(user)).character(id, { fields: [], lists: [] }) === null ? null : elsewhere.counts(user, tab, id);
        },
        names: elsewhere.names,
        shownTab: elsewhere.shownTab,
        showTab: elsewhere.showTab,
    };
}
