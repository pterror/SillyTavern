import assert from 'node:assert/strict';

const REF = '\u0000ref';

/**
 * A window's entities as plain data, updated by applying `packages/protocol` pushes (the page's client keeps the same
 * in a Solid store).
 */
export function windowCopy() {
    /** @type {Map<string, Record<string, any>>} */
    const entities = new Map();
    const resolve = (/** @type {any} */ value) => {
        if (Array.isArray(value)) return value.map(resolve);
        if (value === null || typeof value !== 'object') return value;
        if (typeof value[REF] === 'string') return entities.get(value[REF]);
        return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, resolve(field)]));
    };
    const keyOf = (/** @type {object} */ entity) => [...entities].find(([, each]) => each === entity)?.[0];
    const applyRecord = (/** @type {Record<string, any>} */ target, /** @type {Record<string, any>} */ fields) => {
        for (const [name, change] of Object.entries(fields)) {
            if ('d' in change) delete target[name];
            else if ('s' in change) target[name] = resolve(change.s);
            else if ('r' in change) {
                if (target[name] === null || typeof target[name] !== 'object') target[name] = {};
                applyRecord(target[name], change.r);
            } else if ('l' in change) {
                const from = (target[name] ?? []).map(keyOf);
                const out = [];
                let at = 0;
                for (const edit of change.l) {
                    if (Array.isArray(edit)) out.push(...edit);
                    else if (edit >= 0) out.push(...from.slice(at, (at += edit)));
                    else at -= edit;
                }
                out.push(...from.slice(at));
                target[name] = out.map(key => entities.get(key));
            } else target[name] = merged(target[name], resolve(change.m));
        }
    };
    const merged = (/** @type {any} */ held, /** @type {any} */ change) => {
        if (!held || typeof held !== 'object' || !change || typeof change !== 'object' || Array.isArray(change)) return change;
        for (const [name, value] of Object.entries(change)) held[name] = merged(held[name], value);
        return held;
    };
    return {
        entities,
        /** @param {any} push */
        apply(push) {
            for (const change of push.entities) if (!entities.has(change.k)) entities.set(change.k, {});
            for (const change of push.entities) {
                const entity = /** @type {Record<string, any>} */ (entities.get(change.k));
                if (change.v) {
                    for (const name of Object.keys(entity)) delete entity[name];
                    Object.assign(entity, resolve(change.v));
                } else applyRecord(entity, change.f);
            }
            for (const key of push.drop) entities.delete(key);
        },
    };
}

/**
 * Test client for a UI window: connects to `ui`, records and applies pushes, and sends actions.
 * @param {{ connect: Function }} ui
 * @param {{ handle: string, directories: { root: string } }} user
 * @param {string} home
 * @param {Record<string, string>} [pages] page tab session -> session it acts for
 */
export async function uiWindow(ui, user, home, pages = {}) {
    const copy = windowCopy();
    /** @type {any[]} */
    const pushes = [];
    let applied = 0;
    /** @type {(() => void)[]} */
    let waiting = [];
    const push = (/** @type {any} */ each) => {
        pushes.push(each);
        assert.equal(each.seq, applied + 1, 'pushes arrive in order');
        applied = each.seq;
        copy.apply(each);
        for (const done of waiting) done();
        waiting = [];
    };
    const connection = ui.connect(user, home, null, { push });
    const detaches = [connection.attach(home), ...Object.entries(pages).map(([page, actsFor]) => connection.attach(page, actsFor))];

    /**
     * @param {string} type
     * @param {unknown} payload
     * @param {string} [session] session of the acting tab
     * @param {{ id?: string, upload?: { path: string, name: string, type: string, size: number } }} [more]
     * @returns {Promise<any>} the answer, after the pushes up to `answer.at.seq` are applied
     */
    async function act(type, payload, session = home, more = {}) {
        const answer = await connection.act({ ...more, session, type, payload });
        while (answer.at && applied < answer.at.seq) await new Promise(done => waiting.push(/** @type {() => void} */ (done)));
        return answer;
    }

    const sessions = Object.fromEntries([home, ...Object.keys(pages)].map(session => [session, { views: [] }]));
    await act('window.sync', { held: {}, sessions });
    return {
        act,
        pushes,
        view: (/** @type {string} */ key, session = home) => copy.entities.get(`${session} ${key}`)?.value,
        // Resolves at the next push.
        pushed: () => new Promise(done => waiting.push(/** @type {() => void} */ (done))),
        async close() {
            for (const detach of detaches) detach();
            connection.close();
        },
    };
}
