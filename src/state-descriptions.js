/**
 * What the user calls a state and how they mark it: its name, picture, tags and favorite mark. A message has it in one
 * value (`META.described`); a start has it as an entity of the library does.
 */
import { META } from './chat-codec.js';
import { FIELD, HISTORY_PICTURE_FIELD } from './library-codes.js';

/**
 * @typedef {import('./held.js').Point} Point
 * @typedef {{ lib: import('./library-engine.js').LibraryEngine, chats: import('./chat-engine.js').ChatEngine }} Stores
 */

/**
 * `picture`: the path of a stored image. `tags`: their keys. What a state doesn't have is left out.
 * @typedef {{ name?: string, picture?: string, favorite?: true, tags?: string[] }} Description
 */

/**
 * `null` takes it away; `undefined` leaves it.
 * @typedef {{ name?: string | null, picture?: string | null, favorite?: boolean, tags?: string[] }} DescriptionChange
 */

/**
 * Two states are described the same if this is equal.
 * @param {Description} description
 * @returns {string} as `META.described` holds it, '' for none
 */
export function descriptionText({ name, picture, favorite, tags = [] }) {
    const kept = {
        ...(name ? { name } : {}),
        ...(picture ? { picture } : {}),
        ...(favorite ? { favorite } : {}),
        ...(tags.length ? { tags: [...new Set(tags)].sort() } : {}),
    };
    return Object.keys(kept).length ? JSON.stringify(kept) : '';
}

/**
 * @param {Description} now
 * @param {DescriptionChange} change
 * @returns {Description}
 */
export function redescribed(now, { name = now.name, picture = now.picture, favorite = now.favorite, tags = now.tags }) {
    return JSON.parse(
        descriptionText({
            name: name ?? undefined,
            picture: picture ?? undefined,
            favorite: favorite || undefined,
            tags,
        }) || '{}',
    );
}

/**
 * @param {Stores} stores
 * @param {Point[]} points
 * @returns {Promise<Description[]>} in the order of `points`; nothing for one that is gone
 */
export async function descriptionsOf({ lib, chats }, points) {
    const trees = [...new Set(points.filter((point) => point.at === null).map((point) => point.tree))];
    const [entities, tags, stored] = await Promise.all([
        trees.length ? lib.entities(trees, { fields: [FIELD.name, HISTORY_PICTURE_FIELD], lists: [] }) : [],
        lib.tags.tagIdsFor(trees),
        chats.stored(points.flatMap((point) => point.at ?? [])),
    ]);
    /** @type {Map<bigint, Description>} */
    const ofStarts = new Map(
        trees.map((tree, i) => {
            const entity = entities[i];
            if (!entity || entity.damaged) return [tree, {}];
            const textOf = (/** @type {number} */ field) =>
                entity.values.find((/** @type {any} */ v) => v.field === field)?.text;
            return [
                tree,
                redescribed(
                    {},
                    {
                        name: textOf(FIELD.name),
                        picture: textOf(HISTORY_PICTURE_FIELD),
                        favorite: !!entity.fav,
                        tags: tags[String(tree)],
                    },
                ),
            ];
        }),
    );
    const ofMessages = points.map(({ at }) => {
        const json =
            at === null
                ? undefined
                : stored.get(at)?.values?.find((/** @type {any} */ v) => v.field === META.described)?.json;
        return /** @type {Description} */ (json ? JSON.parse(json) : {});
    });
    const keys = [...new Set(ofMessages.flatMap((description) => description.tags ?? []))];
    const statuses = await lib.tags.status(keys);
    const live = new Map(
        keys.map((key, i) => [key, statuses[i]?.state === 'deleted' ? (statuses[i].into ?? null) : key]),
    );
    return points.map(({ tree, at }, i) =>
        at === null
            ? (ofStarts.get(tree) ?? {})
            : redescribed(ofMessages[i], {
                ...(ofMessages[i].tags
                    ? { tags: ofMessages[i].tags.map((key) => live.get(key)).filter((key) => key != null) }
                    : {}),
            }),
    );
}

/**
 * What states go under: the name and picture of the nearest one, itself or above it, that has some.
 * @param {Stores} stores
 * @param {Point[]} points
 * @returns {Promise<{ name: string | null, picture: string | null }[]>} in the order of `points`
 */
export async function titlesOf(stores, points) {
    /** @type {Point[][]} */
    const lines = await Promise.all(
        points.map(async ({ tree, at }) => {
            const above = at === null ? [] : await stores.lib.store.chatQuery('describedAbove', { tree, at });
            return [...above.map((/** @type {bigint} */ message) => ({ tree, at: message })), { tree, at: null }];
        }),
    );
    const descriptions = await descriptionsOf(stores, lines.flat());
    return lines.map((line) => {
        const own = descriptions.splice(0, line.length);
        return {
            name: own.find(({ name }) => name)?.name ?? null,
            picture: own.find(({ picture }) => picture)?.picture ?? null,
        };
    });
}

/**
 * Records that describe a start.
 * @param {Stores} stores
 * @param {Description} now
 * @param {Description} next
 * @returns {Promise<(tree: bigint) => object[]>}
 */
export async function startDescribing({ lib }, now, next) {
    const changedTags = [
        ...(next.tags ?? []).filter((key) => !now.tags?.includes(key)).map((key) => ({ key, assigned: true })),
        ...(now.tags ?? []).filter((key) => !next.tags?.includes(key)).map((key) => ({ key, assigned: false })),
    ];
    /** @type {{ tag: bigint, assigned: boolean }[]} */
    const tags = [];
    for (const { key, assigned } of changedTags) {
        const { id } = await lib.tags.assignable(key);
        if (id !== null) tags.push({ tag: id, assigned });
    }
    /** @type {[number, string | undefined, string | undefined][]} */
    const texts = [
        [FIELD.name, now.name, next.name],
        [HISTORY_PICTURE_FIELD, now.picture, next.picture],
    ];
    return (entity) => [
        ...texts.flatMap(([field, was, text]) =>
            text === was
                ? []
                : [
                    text === undefined
                        ? { kind: 'valueDelete', entity, field }
                        : { kind: 'textValue', entity, field, text },
                ],
        ),
        ...(now.favorite === next.favorite ? [] : [{ kind: 'fav', entity, fav: !!next.favorite }]),
        ...tags.map((change) => ({ kind: 'tagAssign', entity, ...change })),
    ];
}
