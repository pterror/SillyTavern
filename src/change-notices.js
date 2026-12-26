import { debounce } from './util.js';
import { reading } from '../engine/reads.js';

/**
 * What the old page is told about changes to the library; new pages follow their views instead. Each notice has a
 * `type`; `{}` means the library changed.
 * @param {object} o
 * @param {import('./user-stores.js').UserStore} o.store
 * @param {(notice: object) => void} o.send
 * @returns {Promise<{ close(): void }>}
 */
export async function startNotices({ store, send }) {
    const { lib } = store;

    const changed = debounce(() => send({}), 500, 2000);

    let entityEnd = await lib.changesEnd();
    const onCommit = () => reading(async () => {
        try {
            const nextEntity = await lib.changesEnd();
            if (nextEntity !== entityEnd && await lib.feedChanged(entityEnd, nextEntity)) changed();
            entityEnd = nextEntity;
        } catch (err) {
            console.error('[notices] failed to send change:', err);
        }
    });
    const onGreetingEdited = (/** @type {any} */ { card, edit, base_revision, revision }) => send({ type: 'greeting-edit', character: String(card), edit, base_revision, revision });
    /** @type {[{ on: Function, off: Function }, string, Function][]} */
    const listeners = [
        [store.events, 'commit', onCommit],
        [store.events, 'greeting-edited', onGreetingEdited],
    ];
    for (const [emitter, event, listener] of listeners) emitter.on(event, listener);
    return {
        close() {
            for (const [emitter, event, listener] of listeners) emitter.off(event, listener);
            changed.cancel();
        },
    };
}
