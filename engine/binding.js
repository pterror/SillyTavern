import { connect } from 'bun';
import { JSCallback, dlopen } from 'bun:ffi';
import { isMainThread } from 'node:worker_threads';

import { AnswerReader, DONE, FAILED, NOTICE, REFUSED, RequestWriter } from './wire.js';

/**
 * The engine's library (`src/ffi/mod.rs`) as JavaScript classes. Ids, positions and versions are BigInts. A request the
 * engine can't make sense of throws; whatever happens later rejects the promise.
 */

/** `VERSION` in `src/ffi/mod.rs`. */
const VERSION = 3;

/**
 * An entry's being in a lorebook: `place` is that place's id, `entity` the entry's own values.
 * @typedef {{ place: bigint, entry: bigint, key: string, position: number, displayIndex: number | null, entity: any }} PlacedEntry
 */

/** Flags of a request, as in `src/ffi/ops.rs`. */
const NOW = 1;
const DIRECT = 2;
const WATCHED = 4;

/** Milliseconds of reads answered in the call that one turn of the event loop takes; timers can't run meanwhile. */
const DIRECT_PER_TURN = 1;

const symbols = /** @type {const} */ ({
    st_version: { args: [], returns: 'u32' },
    st_new: { args: ['ptr'], returns: 'u64_fast' },
    st_socket: { args: ['u64'], returns: 'i32' },
    st_call: { args: ['u64', 'buffer', 'usize', 'buffer', 'usize'], returns: 'i64_fast' },
    st_take: { args: ['u64', 'buffer', 'usize'], returns: 'i64_fast' },
    st_drop: { args: ['u64'], returns: 'u32' },
});

/**
 * @param {number} status
 * @param {string} message
 */
function engineError(status, message) {
    return Object.assign(new Error(message), { code: status === FAILED ? 'GenericFailure' : 'InvalidArg' });
}

/** This realm's connection to the engine: sends requests, and hands out the answers and notices that come back. */
class Port {
    #library;
    #number;
    #dropped = false;
    #writer = new RequestWriter();
    /** Answers given in the call; apart from `#taken`, since a watcher that is being told may call. */
    #out = Buffer.allocUnsafeSlow(512 << 10);
    #outReader = new AnswerReader(this.#out);
    #taken = Buffer.allocUnsafeSlow(256 << 10);
    #takenReader = new AnswerReader(this.#taken);
    /** @type {Map<number, { resolve: (value: any) => void, reject: (error: unknown) => void }>} by ticket */
    #due = new Map();
    #tickets = 0;
    #numbers = 0;
    /** Neither way of waking keeps the process running while an answer is due; this does. */
    #hold = setInterval(() => {}, 2 ** 30).unref();
    /** Whether a read was sent since the last microtask checkpoint. */
    #beside = false;
    /** Milliseconds spent on direct reads in this turn of the event loop. */
    #spent = 0;
    /** @type {JSCallback | null} */
    #callback = null;
    /** @type {Map<number, (changes: Changes) => void>} by store */
    watchers = new Map();

    /**
     * @param {string} file
     * @param {boolean} callback wake by a call, not a socket
     */
    constructor(file, callback) {
        this.#library = dlopen(file, symbols).symbols;
        const version = this.#library.st_version();
        if (version !== VERSION) throw new Error(`${file} has version ${version} of the engine's interface, not ${VERSION}.`);
        if (callback) {
            // The engine would call it after a terminated worker's JavaScript is gone, which crashes the process.
            if (!isMainThread) throw new Error('The engine doesn\'t run in a worker on this platform.');
            this.#callback = new JSCallback(() => this.#drain(), { returns: 'void', threadsafe: true });
        }
        this.#number = Number(this.#library.st_new(this.#callback?.ptr ?? null));
        if (this.#number === 0) throw new Error('The engine could not open a port.');
        if (!callback) this.#listen(this.#library.st_socket(this.#number));
    }

    /**
     * @param {number} fd
     */
    #listen(fd) {
        const connecting = connect({
            fd,
            socket: { data: () => this.#drain() },
        });
        connecting.then((/** @type {any} */ socket) => {
            socket.unref();
            // Answers from before the socket was watched.
            this.#drain();
        });
    }

    /** A number for a store, snapshot or load. */
    number() {
        return ++this.#numbers;
    }

    /**
     * @param {number} ticket
     * @param {number} store
     * @param {number} snapshot
     * @param {number} flags
     * @param {string} operation
     * @param {unknown[]} args
     * @returns {{ status: number, value: any } | null} null if the answer comes later
     */
    #call(ticket, store, snapshot, flags, operation, args) {
        const request = this.#writer.write(ticket, snapshot, store, flags, operation, args);
        const size = Number(this.#library.st_call(this.#number, request, request.length, this.#out, this.#out.length));
        if (size === 0) return null;
        if (size < 0) throw new Error('The engine is closed.');
        let reader = this.#outReader;
        if (size > this.#out.length) {
            const large = Buffer.allocUnsafeSlow(size);
            this.#library.st_take(this.#number, large, size);
            reader = new AnswerReader(large);
        }
        const status = reader.status(0);
        const value = reader.value(0);
        if (status === REFUSED) throw engineError(status, value);
        return { status, value };
    }

    /**
     * Runs an operation that answers in the call, however long it takes.
     * @param {number} store
     * @param {number} snapshot
     * @param {string} operation
     * @param {unknown[]} args
     */
    now(store, snapshot, operation, args) {
        const answer = this.#call(0, store, snapshot, NOW, operation, args);
        if (!answer) throw new Error(`${operation} doesn't answer in the call.`);
        if (answer.status !== DONE) throw engineError(answer.status, answer.value);
        return answer.value;
    }

    /**
     * Like `now`, for letting go of something, which a dropped port already did.
     * @param {number} store
     * @param {number} snapshot
     * @param {string} operation
     * @param {unknown[]} args
     */
    forget(store, snapshot, operation, args) {
        if (!this.#dropped) this.now(store, snapshot, operation, args);
    }

    /**
     * @param {number} store
     * @param {number} snapshot
     * @param {number} flags
     * @param {string} operation
     * @param {unknown[]} args
     * @returns {Promise<any>}
     */
    send(store, snapshot, flags, operation, args) {
        const ticket = ++this.#tickets;
        const answer = this.#call(ticket, store, snapshot, flags, operation, args);
        if (answer) return answer.status === DONE ? Promise.resolve(answer.value) : Promise.reject(engineError(answer.status, answer.value));
        return new Promise((resolve, reject) => {
            this.#due.set(ticket, { resolve, reject });
            if (this.#due.size === 1) this.#hold.ref();
        });
    }

    /**
     * Like `send`, for reads. The first of those sent together is answered in the call if nothing it reads has to be waited
     * for; the others run side by side on engine threads.
     * @param {number} store
     * @param {number} snapshot
     * @param {number} flags
     * @param {string} operation
     * @param {unknown[]} args
     * @returns {Promise<any>}
     */
    read(store, snapshot, flags, operation, args) {
        if (this.#beside || this.#spent > DIRECT_PER_TURN) return this.send(store, snapshot, flags, operation, args);
        this.#beside = true;
        queueMicrotask(() => {
            this.#beside = false;
        });
        if (this.#spent === 0) setImmediate(() => {
            this.#spent = 0;
        });
        const start = performance.now();
        try {
            return this.send(store, snapshot, flags | DIRECT, operation, args);
        } finally {
            this.#spent += performance.now() - start;
        }
    }

    #drain() {
        for (;;) {
            let size = Number(this.#library.st_take(this.#number, this.#taken, this.#taken.length));
            if (size === 0) return;
            let reader = this.#takenReader;
            if (size < 0) {
                size = -size;
                const large = Buffer.allocUnsafeSlow(size);
                this.#library.st_take(this.#number, large, size);
                reader = new AnswerReader(large);
            }
            for (let at = 0; at < size; at += reader.size(at)) this.#give(reader, at);
        }
    }

    /**
     * @param {AnswerReader} reader
     * @param {number} at
     */
    #give(reader, at) {
        const ticket = reader.ticket(at);
        const status = reader.status(at);
        if (status === NOTICE) {
            const changes = new Changes(this, reader.value(at));
            try {
                this.watchers.get(ticket)?.(changes);
            } catch (error) {
                // Uncaught, as from any event handler; what else came still gets handed out.
                queueMicrotask(() => {
                    throw error;
                });
            }
            return;
        }
        const due = this.#due.get(ticket);
        if (!due) return;
        this.#due.delete(ticket);
        if (this.#due.size === 0) this.#hold.unref();
        try {
            const value = reader.value(at);
            if (status === DONE) due.resolve(value);
            else due.reject(engineError(status, value));
        } catch (error) {
            due.reject(error);
        }
    }

    /**
     * Ends the connection; an engine thread closes the stores that no other realm has open. What is due is rejected.
     */
    drop() {
        if (this.#dropped) return;
        this.#dropped = true;
        this.#library.st_drop(this.#number);
        // Only now: the engine may call it until the port is dropped.
        this.#callback?.close();
        clearInterval(this.#hold);
        for (const { reject } of this.#due.values()) reject(new Error('The engine is closed.'));
        this.#due.clear();
    }
}

/** @type {FinalizationRegistry<() => void>} */
const collected = new FinalizationRegistry(forget => forget());

/** Which derived keys one or more publishes wrote. */
export class Changes {
    #port;
    #number;

    /**
     * @param {Port} port
     * @param {{ number: number, seq: number, keys: number }} notice
     */
    constructor(port, { number, seq, keys }) {
        this.#port = port;
        this.#number = number;
        /** Number of the last publish it covers, counted from the store's opening. */
        this.seq = seq;
        /** How many keys were written; 0 if any may have been. */
        this.keys = keys;
        collected.register(this, () => port.forget(0, 0, 'forgetChanges', [number]));
    }

    /**
     * Whether they touch what a snapshot read.
     * @param {number} snapshot
     */
    touch(snapshot) {
        return this.#port.now(0, snapshot, 'meets', [this.#number]);
    }
}

/**
 * The engine's side of a snapshot. Collected once neither the snapshot nor its `Visits` is in use.
 */
class Pinned {
    /**
     * @param {Port} port
     * @param {boolean} watched
     */
    constructor(port, watched) {
        this.port = port;
        this.watched = watched;
        this.number = port.number();
        this.released = false;
        /** `used`: the engine knows the number, which it does from the first read on. */
        this.known = { used: false };
        const { number, known } = this;
        collected.register(this, () => {
            if (known.used) port.forget(0, number, 'forgetSnapshot', []);
        });
    }
}

/** Key ranges a snapshot's reads depended on; later reads of it count too. */
export class Visits {
    #pinned;

    /**
     * @param {Pinned} pinned
     */
    constructor(pinned) {
        this.#pinned = pinned;
    }

    /**
     * Whether `changes` touches any of them.
     * @param {Changes} changes
     * @returns {boolean}
     */
    meets(changes) {
        return this.#pinned.known.used && changes.touch(this.#pinned.number);
    }
}

/**
 * Read-only view of the store at one state, that of its first read. `release` lets the store free what only this snapshot
 * holds; reads already sent finish on its state.
 */
export class Snapshot {
    #port;
    /** Kept, since the engine closes a store that was collected. */
    #store;
    #storeNumber;
    /** null for one state per read. */
    #pinned;

    /**
     * @param {Port} port
     * @param {Store} store
     * @param {number} storeNumber
     * @param {Pinned | null} pinned
     */
    constructor(port, store, storeNumber, pinned) {
        this.#port = port;
        this.#store = store;
        this.#storeNumber = storeNumber;
        this.#pinned = pinned;
    }

    #number() {
        if (!this.#pinned) return 0;
        if (this.#pinned.released) throw engineError(REFUSED, 'snapshot released');
        this.#pinned.known.used = true;
        return this.#pinned.number;
    }

    /**
     * @param {string} operation
     * @param {unknown[]} args
     * @returns {Promise<any>}
     */
    _read(operation, args) {
        return this.#port.read(this.#storeNumber, this.#number(), this.#pinned?.watched ? WATCHED : 0, operation, args);
    }

    /**
     * @param {bigint} book
     */
    worldBookSync(book) {
        return this.#port.now(this.#storeNumber, this.#number(), 'worldBook', [book]);
    }

    /**
     * @param {bigint} book
     * @returns {boolean}
     */
    worldBookExistsSync(book) {
        return this.#port.now(this.#storeNumber, this.#number(), 'worldBookExists', [book]);
    }

    release() {
        const pinned = this.#pinned;
        if (!pinned || pinned.released) return;
        pinned.released = true;
        if (!pinned.known.used) return;
        this.#port.now(0, pinned.number, 'release', []);
        if (!pinned.watched) pinned.known.used = false;
    }

    /** Only of a watched snapshot. */
    visited() {
        if (!this.#pinned?.watched) throw new Error('This snapshot doesn\'t keep what it reads.');
        return new Visits(this.#pinned);
    }
}

/** Reads of a snapshot (`on_snapshot` in `src/ffi/ops.rs`), each giving a promise. */
const PROMISED = [
    'chatQuery', 'chatSearchList', 'chatSearchMessages', 'deletedTagByNames', 'fav', 'libraryByHash', 'libraryEntities',
    'libraryIds', 'libraryKeys', 'libraryNextId', 'libraryOfType', 'libraryPage', 'libraryPages', 'librarySearch',
    'libraryTagIds', 'meta', 'pairsMode', 'search', 'tagAssignments', 'tagByNames', 'tagCounts', 'tagFeed', 'tagKeys',
    'tagMaxOrder', 'tagPage', 'tagPass', 'tagPositions', 'tagQueue', 'tagStatus', 'tagUnused', 'text', 'version',
    'worldQuery',
];

/** Names of all reads of a snapshot. */
export const READS = [...PROMISED, 'worldBookSync', 'worldBookExistsSync'];

for (const name of PROMISED) {
    Object.defineProperty(Snapshot.prototype, name, {
        value: /** @this {Snapshot} @param {unknown[]} args */ function (...args) {
            return this._read(name, args);
        },
    });
}

export class Store {
    #port;
    #number;
    /** @type {Set<(changes: Changes) => void>} */
    #watchers = new Set();
    /** Reads that each see the store as it is then. */
    now;

    /**
     * @param {Port} port
     * @param {number} number
     */
    constructor(port, number) {
        this.#port = port;
        this.#number = number;
        this.now = new Snapshot(port, this, number, null);
        collected.register(this, () => {
            port.watchers.delete(number);
            port.forget(number, 0, 'forgetStore', []);
        });
    }

    /**
     * @param {string} operation
     * @param {...unknown} args
     * @returns {Promise<any>}
     */
    #send(operation, ...args) {
        return this.#port.send(this.#number, 0, 0, operation, args);
    }

    /** Resolves once the store has read its log. Reads and writes wait for that on their own. */
    ready() {
        return this.#send('ready');
    }

    /**
     * Resolves, once the records are on disk, to their positions, or to `{ conflict }` if a `basis` is stale. Changes are
     * told to `watch`ers before.
     * @param {object[]} records
     * @returns {Promise<bigint[] | { conflict: string, of: string, basis: bigint | null, now: bigint | null }>}
     */
    commit(records) {
        return this.#send('commit', records);
    }

    /**
     * @param {object[]} puts
     * @param {number} now
     * @param {number} granularity
     */
    tokenCachePut(puts, now, granularity) {
        return this.#send('tokenCachePut', puts, now, granularity);
    }

    /**
     * @param {number} table
     * @param {number} cap
     * @param {number} batch
     * @returns {Promise<boolean>} whether there is more to do
     */
    tokenCacheEvict(table, cap, batch) {
        return this.#send('tokenCacheEvict', table, cap, batch);
    }

    /**
     * @returns {Promise<boolean>} whether there is more to do
     */
    pairsStep() {
        return this.#send('pairsStep');
    }

    /**
     * @param {number} limit
     * @returns {Promise<{ book: bigint, entry: bigint, changedSources: bigint[], more: boolean } | null>}
     */
    worldbuildingRelationStep(limit) {
        return this.#send('worldbuildingRelationStep', limit);
    }

    /**
     * @param {bigint} position
     * @returns {Promise<any>} the record there
     */
    read(position) {
        return this.#port.read(this.#number, 0, 0, 'read', [position]);
    }

    /**
     * @param {bigint} from
     * @param {number} limit
     * @returns {Promise<{ records: any[], next: bigint }>}
     */
    feed(from, limit) {
        return this.#send('feed', from, limit);
    }

    /**
     * The character, and a lorebook if one is given, as they would be after committing `records`; bases are ignored.
     * @param {object[]} records
     * @param {bigint | number} character
     * @param {bigint | number} [book]
     * @returns {Promise<{ character: any, book: any, entries: PlacedEntry[] }>}
     */
    cardPreview(records, character, book) {
        return this.#send('cardPreview', records, character, book);
    }

    /**
     * @returns {bigint}
     */
    durableEnd() {
        return this.#port.now(this.#number, 0, 'durableEnd', []);
    }

    stats() {
        return this.#port.now(this.#number, 0, 'stats', []);
    }

    /**
     * Starts a bulk load; one at a time.
     * @param {number} [budget] bytes of memory it may use
     */
    load(budget) {
        const number = this.#port.number();
        this.#port.now(this.#number, 0, 'load', [number, budget]);
        return new Load(this.#port, number);
    }

    /**
     * @param {{ watched?: boolean }} [options] `watched`: keep what it reads, for `visited`
     */
    snapshot({ watched = false } = {}) {
        return new Snapshot(this.#port, this, this.#number, new Pinned(this.#port, watched));
    }

    /**
     * Calls `watcher` with the changes of each publish of derived entries (commit, job step, cleaning), or of several at
     * once if they come faster than this realm takes them. Doesn't keep the process running.
     * @param {(changes: Changes) => void} watcher
     */
    watch(watcher) {
        if (this.#watchers.size === 0) {
            const watchers = this.#watchers;
            this.#port.watchers.set(this.#number, changes => {
                for (const each of watchers) each(changes);
            });
            this.#port.now(this.#number, 0, 'watch', []);
        }
        this.#watchers.add(watcher);
    }

    /** Resolves once the store is closed: everything outstanding is answered, and its directory can be opened again. */
    close() {
        return this.#send('close');
    }
}

export class Load {
    #port;
    #number;

    /**
     * @param {Port} port
     * @param {number} number
     */
    constructor(port, number) {
        this.#port = port;
        this.#number = number;
        collected.register(this, () => port.forget(0, 0, 'loadAbandon', [number]));
    }

    /**
     * @param {object[]} records
     * @returns {Promise<void>}
     */
    add(records) {
        return this.#port.send(0, 0, 0, 'loadAdd', [this.#number, records]);
    }

    finish() {
        return this.#port.send(0, 0, 0, 'loadFinish', [this.#number]);
    }

    abandon() {
        this.#port.now(0, 0, 'loadAbandon', [this.#number]);
    }
}

/**
 * Loads the library `file` and opens this realm's port to it.
 * @param {string} file
 * @param {{ callback?: boolean }} [options] `callback`: wake by a call, not a socket; where there are no socket pairs
 */
export function openBinding(file, { callback = process.platform === 'win32' } = {}) {
    const port = new Port(file, callback);
    const opening = async (/** @type {string} */ operation, /** @type {string} */ dir) => {
        const number = port.number();
        await port.send(number, 0, 0, operation, [dir]);
        return new Store(port, number);
    };
    return {
        Store: {
            open: (/** @type {string} */ dir) => opening('open', dir),
            openReadOnly: (/** @type {string} */ dir) => opening('openReadOnly', dir),
            openSync: (/** @type {string} */ dir) => {
                const number = port.number();
                port.now(number, 0, 'open', [dir]);
                return new Store(port, number);
            },
        },
        /**
         * Where each text matches all clauses: starts and ends of the matches in UTF-16 units, or null.
         * @param {{ text: string, prefix: boolean, negate: boolean }[]} clauses
         * @param {string[]} texts
         * @returns {(number[] | null)[]}
         */
        textMatches: (clauses, texts) => port.now(0, 0, 'textMatches', [clauses, texts]),
        /**
         * Bytes the engine has allocated now.
         * @returns {number}
         */
        memoryCommitted: () => port.now(0, 0, 'memoryCommitted', []),
        /** Makes the next reads go to the files, for tests that changed them. */
        forgetRecords: () => port.now(0, 0, 'forgetRecords', []),
        drop: () => port.drop(),
    };
}
