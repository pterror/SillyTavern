/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach, jest } from 'bun:test';
import { storedTagDefinitions, storedTagNameStyle } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/endpoints/content-manager.js')} */
let contentManager;

const ST_DEFAULT_ID = '1345561466591';

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    contentManager = await import('../src/endpoints/content-manager.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-settings-template-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

describe('checkForNewContent', () => {
    test('tags default_Seraphina.png with "ST Default"', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const { directories } = user;

        await contentManager.checkForNewContent([directories]);
        const { resumeStoreWork } = await import('../src/user-stores.js');
        await resumeStoreWork([directories]);

        const definitions = await storedTagDefinitions(user.store.lib);
        expect(definitions.map(tag => tag.id)).toEqual([ST_DEFAULT_ID]);
        expect(definitions[0]).toMatchObject({ id: ST_DEFAULT_ID, name: 'ST Default' });
        expect(definitions[0]).not.toHaveProperty('color');
        expect(await storedTagNameStyle(user.store.lib, ST_DEFAULT_ID)).toEqual({ rest: [{ property: 'background-color', value: 'rgba(108, 32, 32, 1)' }] });
        const seraphina = await fixture.characterIn(user.store, 'default_Seraphina.png');
        expect((await user.store.lib.tags.tagIdsFor([BigInt(seraphina)]))[seraphina]).toEqual([ST_DEFAULT_ID]);
    });
});
