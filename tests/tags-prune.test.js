/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import { storedTagDefinitions, storedTagUsageRows } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-tags-prune-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

function cardJson(name) {
    return JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
}

async function seedCharacter(avatar) {
    return String((await user.store.lib.writeCard({ avatar }, cardJson(avatar.replace(/\.png$/, '')))).id);
}

async function saveTags(ids) {
    for (const id of ids) await user.store.lib.tags.create({ id, name: id });
}

async function tagIds() {
    return (await storedTagDefinitions(user.store.lib)).map(t => t.id).sort();
}

async function unusedCount() {
    return user.store.lib.tags.countUnused();
}

describe('tags.countUnused and tags.prune', () => {
    test('prunes only tags no character or history uses', async () => {
        const alice = await seedCharacter('Alice.png');
        const history = await fixture.writeHistory(user.store.lib);
        await saveTags(['onChar', 'onHistory', 'wasUsed', 'neverUsed']);
        await user.store.lib.tags.assign(BigInt(alice), 'onChar');
        await user.store.lib.tags.assign(BigInt(history), 'onHistory');
        await user.store.lib.tags.assign(BigInt(alice), 'wasUsed');
        await user.store.lib.tags.unassign(BigInt(alice), 'wasUsed');

        expect(await unusedCount()).toBe(2);

        const deleted = await user.store.lib.tags.prune(500);
        expect(deleted.sort()).toEqual(['neverUsed', 'wasUsed']);

        expect(await tagIds()).toEqual(['onChar', 'onHistory']);
        expect(await unusedCount()).toBe(0);
    });

    test('removes each pruned tag and keeps the others', async () => {
        const alice = await seedCharacter('Alice.png');
        await saveTags(['onChar', 'wasUsed']);
        await user.store.lib.tags.assign(BigInt(alice), 'onChar');
        await user.store.lib.tags.assign(BigInt(alice), 'wasUsed');
        await user.store.lib.tags.unassign(BigInt(alice), 'wasUsed');

        const usage = () => storedTagUsageRows(user.store.lib);
        expect(await usage()).toEqual({ onChar: 1, wasUsed: 0 });

        const body = await user.store.lib.tags.prune(500);
        expect(body).toEqual(['wasUsed']);
        expect(await usage()).toEqual({ onChar: 1 });
    });

    test('keeps a tag used only by a batch-imported character', async () => {
        await saveTags(['pendingTag']);
        user.store.lib.beginBatch();
        try {
            const { id } = await user.store.lib.writeCard({ avatar: 'Bob.png' }, cardJson('Bob'));
            expect((await user.store.lib.tags.assign(id, 'pendingTag')).result).toBe('ok');

            expect(await unusedCount()).toBe(0);
            expect(await user.store.lib.tags.prune(500)).toEqual([]);
            expect(await tagIds()).toEqual(['pendingTag']);
        } finally {
            user.store.lib.endBatch();
        }
    });

    test('deletes at most `limit` tags per call', async () => {
        await saveTags(['a', 'b', 'c']);

        const first = await user.store.lib.tags.prune(2);
        expect(first).toHaveLength(2);

        const second = await user.store.lib.tags.prune(2);
        expect(second).toHaveLength(1);

        expect(await tagIds()).toEqual([]);
    });
});
