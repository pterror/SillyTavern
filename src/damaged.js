import { DamagedItem } from '../engine/damaged.js';
import { PromptOverBudgetError } from './prompt/model.js';
import { ENTRY_TITLE_FIELD, FIELD, TYPE } from './library-codes.js';

/**
 * Items the engine reports as damaged (engine/damaged.js): how they are sent to the page, and the message for a
 * request that needs what can't be read.
 */

export { DamagedItem };

// Never a stored key: those are avatar file names, which have an extension, and UUIDs and numbers.
const DAMAGED_ID = /^damaged:([1-9][0-9]*|0)$/;

/** @param {bigint} id stands for the key of an item whose key may be damaged too */
export const damagedId = id => `damaged:${id}`;

/**
 * @param {unknown} key
 * @returns {bigint | null} the item's id when `key` is a `damagedId`
 */
export function idOfDamaged(key) {
    const found = typeof key === 'string' ? DAMAGED_ID.exec(key) : null;
    return found ? BigInt(found[1]) : null;
}

/** A character whose stored values make no card. */
export class BrokenCard extends DamagedItem {
    /**
     * @param {bigint} id
     * @param {unknown} cause
     */
    constructor(id, cause) {
        super({ id, damaged: { file: '', offset: 0 } }, 'entity');
        this.name = 'BrokenCard';
        this.message = `The card of character ${id} can't be put together: ${/** @type {any} */ (cause)?.message ?? cause}`;
        this.cause = cause;
    }
}

export const DAMAGED_MESSAGE = 'This message is damaged and can\'t be read.';

/** A request refused because something it needs is damaged. The message is for the user. */
export class DamagedRefusal extends Error {
    /** @param {string} what subject of the sentence */
    constructor(what) {
        super(`${what} is damaged and can't be read.`);
        this.name = 'DamagedRefusal';
    }
}

// How the engine reports damage in a read that can't leave out the damaged item (LogError::Damaged).
const READ_FAILED = /^record log file \S+ is damaged at byte \d+/;

const failedRead = (/** @type {any} */ error) => typeof error?.message === 'string' && READ_FAILED.test(error.message);

/** @param {unknown} error */
export const isDamage = error => error instanceof DamagedItem || error instanceof DamagedRefusal || failedRead(error);

/** @type {Map<number | null, string>} */
const KINDS = new Map([
    [TYPE.character, 'character'], [TYPE.book, 'world'],
    [TYPE.entry, 'world entry'], [TYPE.place, 'world entry'], [TYPE.tag, 'tag'], [TYPE.history, 'history'],
]);

/**
 * What can still be read of a damaged library item.
 * @param {any} store
 * @param {bigint} id
 * @returns {Promise<{ type: number | null, key: string | null, name: string | null }>}
 */
export async function readableOf(store, id) {
    const [found] = await store.libraryKeys([id]);
    const { type, key } = found && !found.damaged ? found : { type: null, key: null };
    const field = type === TYPE.entry ? ENTRY_TITLE_FIELD : FIELD.name;
    const [named] = await store.libraryEntities([id], { fields: [field], lists: [] });
    const value = named && !named.damaged ? named.values.find((/** @type {any} */ v) => v.field === field) : undefined;
    const text = value?.json === undefined ? value?.text : JSON.parse(value.json);
    return { type, key, name: typeof text === 'string' && text !== '' ? text : null };
}

/**
 * @param {any} store
 * @param {DamagedItem} error
 */
async function refusalFor(store, { kind, id }) {
    if (kind === 'message') return new DamagedRefusal('This message');
    if (kind === 'session') return new DamagedRefusal('This history\'s position');
    const { type, key, name } = await readableOf(store, id);
    const noun = KINDS.get(type) ?? 'saved item';
    if (type === TYPE.entry) {
        /** @type {{ name: string }[][]} */
        const [holders] = await store.worldQuery('entryPlaces', { entries: [id] });
        const where = holders.map(({ name: book }) => `"${book}"`).join(', ');
        return new DamagedRefusal(`The ${noun} ${name === null ? id : `"${name}"`}${where === '' ? '' : ` in ${where}`}`);
    }
    const shown = name ?? (type === TYPE.character ? key : null);
    return new DamagedRefusal(shown === null ? `The ${noun} with id ${id}` : `The ${noun} "${shown}"`);
}

/**
 * `error`, or for one the engine gave for a damaged item, a `DamagedRefusal` naming the item.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {any} error
 * @returns {Promise<any>}
 */
export async function namedDamage(directories, error) {
    if (failedRead(error)) return new DamagedRefusal('Something this needs');
    if (!(error instanceof DamagedItem)) return error;
    const { userStore } = await import('./user-stores.js');
    try {
        return await refusalFor((await userStore(directories)).lib.store, error);
    } catch (unnamed) {
        console.error('Couldn\'t name a damaged item:', unnamed);
        return new DamagedRefusal(`The saved item ${error.id}`);
    }
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {unknown} error
 * @param {string} [outcome] what didn't happen, as a sentence
 * @returns {Promise<string | null>} null when `error` is another failure
 */
export async function damageMessage(directories, error, outcome = 'It wasn\'t changed.') {
    return isDamage(error) ? `${(await namedDamage(directories, error)).message} ${outcome}`.trimEnd() : null;
}

/**
 * The message for a prompt that couldn't be built.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {any} error
 * @param {string} [otherwise] used when `error` has no message
 * @returns {Promise<string>}
 */
export async function promptFailure(directories, error, otherwise = 'Could not resolve this generation request') {
    if (error instanceof PromptOverBudgetError) return `The prompt needs at least ${error.kept} tokens, but only ${error.budget} fit.`;
    return await damageMessage(directories, error, 'The prompt wasn\'t sent.') ?? error?.message ?? otherwise;
}

/**
 * The answer to a request for a reply whose prompt couldn't be built.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {any} error
 * @param {string} contextSetting name of the setting with the context size
 */
export async function promptFailureBody(directories, error, contextSetting) {
    return {
        error: { message: await promptFailure(directories, error) },
        ...(error instanceof PromptOverBudgetError
            ? { over_budget: { needed: error.kept, fits: error.budget, parts: error.sections, setting: contextSetting } }
            : {}),
    };
}

/**
 * Answers a request that failed on a damaged item. Pages read the message from different ones of these properties.
 * @param {import('express').Response} response
 * @param {unknown} error
 * @param {string} [outcome] as for `damageMessage`
 * @returns {Promise<boolean>} false when `error` is another failure, which the caller answers
 */
export async function sentDamaged(response, error, outcome) {
    const message = response.headersSent ? null : await damageMessage(/** @type {any} */ (response.req).user.directories, error, outcome);
    if (message === null) return false;
    console.warn(message);
    response.status(409).send({ ok: false, error: message, reason: message, message });
    return true;
}
