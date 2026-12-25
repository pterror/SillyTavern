import { SELECTION_COUNT_LIMIT } from '@st/worldbuilding/protocol';
import { worldKey } from './worldbuilding-worlds.js';

/**
 * The entry or lorebook that a bulk action puts entries in.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint} book
 * @param {import('../world-info-engine.js').BulkAction} action
 * @returns {Promise<import('@st/worldbuilding/protocol').Named | null>}
 */
async function targetOf(lib, book, action) {
    const world = 'moveToWorld' in action ? action.moveToWorld : 'putIn' in action ? action.putIn : null;
    if (world !== null) {
        const name = await worldKey(lib, BigInt(world));
        return name === null ? null : { thing: world, text: name, labelKind: 'name' };
    }
    const entry = 'moveTo' in action ? action.moveTo.target : 'alsoPutIn' in action ? action.alsoPutIn.target : null;
    if (entry === null) return null;
    const [label] = await lib.store.worldQuery('worldbuildingLabels', { book, entities: [BigInt(entry)] });
    return label ?? null;
}

/**
 * @param {import('@st/worldbuilding/server').SessionSelection} selection
 * @returns {{ selected: import('../world-info-engine.js').BulkSelected, except: string[] }}
 */
export function bulkSelection(selection) {
    if (selection.base === 'none') return { selected: { entries: selection.except }, except: [] };
    if (selection.filter === null) return { selected: { world: true }, except: selection.except };
    return { selected: { query: selection.filter.query, chips: selection.filter.chips }, except: selection.except };
}

/**
 * @param {{ libOf: (user: import('@st/server-ui').User) => Promise<import('../library-engine.js').LibraryEngine> }} wiring
 * @returns {Pick<import('@st/worldbuilding/server').Ports, 'readSelection' | 'startBulk' | 'readBulkJobs' | 'restoreDeleted'>}
 */
export function worldbuildingBulkPorts({ libOf }) {
    return {
        async readSelection(user, selection, walkSteps) {
            const lib = await libOf(user);
            const book = BigInt(selection.book);
            if (selection.base === 'none') {
                /** @type {bigint[]} */
                const live = await lib.store.worldQuery('worldbuildingLiveEntriesOf', { book, entities: selection.except.map(BigInt) });
                const kept = new Set(live.map(String));
                return { except: selection.except.filter(entry => kept.has(entry)), matching: null, matchingCapped: false };
            }
            const { matching, capped } = await lib.books.selectionCount(book, bulkSelection(selection), SELECTION_COUNT_LIMIT, walkSteps);
            return { except: selection.except, matching, matchingCapped: capped };
        },
        async startBulk(who, selection, action, loopCheckLimit) {
            const lib = await libOf(who.user);
            const book = BigInt(selection.book);
            const takesOut = 'delete' in action || 'takeOut' in action || 'moveToWorld' in action;
            const set = takesOut ? await lib.books.newDeleteSet() : null;
            /** @type {(import('@st/worldbuilding/protocol').Named | null)[]} */
            const [one] = set !== null && selection.base === 'none' && selection.except.length === 1
                ? await lib.store.worldQuery('worldbuildingLabels', { book, entities: [BigInt(selection.except[0])] })
                : [null];
            const done = await lib.books.startBulk(book, bulkSelection(selection), action, loopCheckLimit, { user: who.user.handle, session: who.session }, set);
            if (set === null || typeof done === 'string' || 'rejected' in done) return done;
            return { ...done, deleted: { set: String(set), one: one ?? null } };
        },
        async restoreDeleted(who, book, set) {
            const lib = await libOf(who.user);
            return lib.books.restoreSet(BigInt(book), BigInt(set), { user: who.user.handle, session: who.session });
        },
        async readBulkJobs(user, book) {
            const lib = await libOf(user);
            const jobs = await lib.books.bulkJobs(BigInt(book));
            return Promise.all(jobs.map(async ({ job, action, done }) => ({
                job: String(job),
                action: /** @type {import('@st/worldbuilding/protocol').BulkAction} */ (action),
                target: await targetOf(lib, BigInt(book), action),
                done,
            })));
        },
    };
}
