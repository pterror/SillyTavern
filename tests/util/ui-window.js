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
 * Test client for a UI window: connects to `ui`, records and applies pushes, and sends actions to `/api/ui/action`.
 * @param {{ router: any, connect: Function }} ui
 * @param {import('express').Express} app an app that serves `ui.router` at `/api/ui/action` for `user`
 * @param {{ handle: string, directories: { root: string } }} user
 * @param {string} home
 * @param {Record<string, string>} [pages] page tab session -> session it acts for
 */
export async function uiWindow(ui, app, user, home, pages = {}) {
    const copy = windowCopy();
    /** @type {any[]} */
    const pushes = [];
    let applied = 0;
    /** @type {(() => void)[]} */
    let waiting = [];
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));

    const connection = ui.connect(user, home, null, (/** @type {any} */ push) => {
        pushes.push(push);
        assert.equal(push.seq, applied + 1, 'pushes arrive in order');
        applied = push.seq;
        copy.apply(push);
        for (const done of waiting) done();
        waiting = [];
    });
    const detaches = [connection.attach(home), ...Object.entries(pages).map(([page, actsFor]) => connection.attach(page, actsFor))];

    /**
     * @param {string} type
     * @param {unknown} payload
     * @param {string} [session] session of the acting tab
     * @returns {Promise<any>} the answer, after the pushes up to `answer.at.seq` are applied
     */
    async function act(type, payload, session = home) {
        const res = await fetch(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/ui/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': session },
            body: JSON.stringify({ type, payload }),
        });
        const text = await res.text();
        const answer = JSON.parse(text);
        while (answer.at && applied < answer.at.seq) await new Promise(done => waiting.push(/** @type {() => void} */ (done)));
        return { ...answer, bytes: Buffer.byteLength(text) };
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
            server.closeAllConnections?.();
            await new Promise(done => server.close(done));
        },
    };
}
