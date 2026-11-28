import process from 'node:process';

const USAGE = `Usage: node scripts/check-settings-values.mjs --store <a user's store folder, as data/<user>/store>
Opens the store read-only (the server must not have it open) and checks that every stored settings value parses as
JSON. Prints how many values it checked and how many are broken, and for each broken one only its entity id and
component name.`;

const args = process.argv.slice(2);
const at = args.indexOf('--store');
const dir = at === -1 ? undefined : args[at + 1];
if (!dir || args.length !== 2) {
    console.error(USAGE);
    process.exit(2);
}

const { loadEngine } = await import('../engine/load.js');
const { STATEMENT_PREFIX, TYPE } = await import('../src/library-codes.js');

const PAGE = 500;
const SETTINGS_TYPES = [...Object.values(TYPE).filter(t => t >= TYPE.user && t <= TYPE.device), TYPE.tabView];
/** Their own values are no settings, but they hold settings statements */
const STATING_TYPES = [TYPE.character, TYPE.group];

/**
 * @param {any} store
 * @param {number} type
 * @returns {AsyncGenerator<{ id: bigint, values: { field: number | string, text?: string, json?: string }[] }>}
 */
async function* entitiesOf(store, type) {
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await store.libraryOfType(type, after, PAGE);
        if (entities.length === 0) return;
        for (const entity of await store.libraryEntities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) {
            if (entity) yield entity;
        }
        if (!more) return;
        after = entities[entities.length - 1].key;
    }
}

const store = await loadEngine().binding.Store.openReadOnly(dir);
let checked = 0;
/** @type {{ id: bigint, field: number | string }[]} */
const broken = [];
try {
    for (const [types, isSetting] of [
        [SETTINGS_TYPES, () => true],
        [STATING_TYPES, (/** @type {number | string} */ field) => typeof field === 'string' && field.startsWith(STATEMENT_PREFIX)],
    ]) {
        for (const type of /** @type {number[]} */ (types)) {
            for await (const entity of entitiesOf(store, type)) {
                for (const value of entity.values) {
                    if (value.json === undefined || !(/** @type {(field: number | string) => boolean} */ (isSetting))(value.field)) continue;
                    checked++;
                    try {
                        JSON.parse(value.json);
                    } catch {
                        broken.push({ id: entity.id, field: value.field });
                    }
                }
            }
        }
    }
} finally {
    await store.close();
}

console.log(`values checked: ${checked}`);
console.log(`values broken: ${broken.length}`);
for (const { id, field } of broken) console.log(`broken: entity ${id} component ${JSON.stringify(field)}`);
process.exit(broken.length === 0 ? 0 : 1);
