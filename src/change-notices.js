import { TAG_USES_FIELD, TYPE } from './library-codes.js';
import { savedViewsEvents } from './saved-views.js';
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
    const tagsChanged = debounce(() => send({ type: 'tags-changed' }), 500, 2000);
    const assignmentsChanged = debounce(() => send({ type: 'tag-assignments-changed' }), 500, 2000);
    const viewsChanged = debounce(() => send({ type: 'views-changed' }), 200, 1000);

    let entityEnd = await lib.changesEnd();
    let assignmentEnd = await lib.tags.entityChangesEnd();
    let tagEnd = await lib.tags.changesSeq();
    const onCommit = (/** @type {any[]} */ records) => reading(async () => {
        try {
            const nextEntity = await lib.changesEnd();
            const nextTag = await lib.tags.changesSeq();
            if (nextEntity !== entityEnd && await lib.feedChanged(entityEnd, nextEntity)) changed();
            if (nextTag !== tagEnd) tagsChanged();
            const nextAssignment = await lib.tags.entityChangesEnd();
            if (nextAssignment !== assignmentEnd) assignmentsChanged();
            assignmentEnd = nextAssignment;
            // A switched use changes no tag feed; the tabs showing that character reread its uses.
            const switched = [...new Set(records.flatMap(r => (r.field === TAG_USES_FIELD ? [r.entity] : [])))];
            if (switched.length > 0) {
                const ids = (await lib.store.libraryKeys(switched)).flatMap((/** @type {any} */ k, /** @type {number} */ i) => (k?.type === TYPE.character ? [String(switched[i])] : []));
                if (ids.length > 0) send({ type: 'tag-uses', ids });
            }
            entityEnd = nextEntity;
            tagEnd = nextTag;
        } catch (err) {
            console.error('[notices] failed to send change:', err);
        }
    });
    const onGreetingEdited = (/** @type {any} */ { card, edit, base_revision, revision }) => send({ type: 'greeting-edit', character: String(card), edit, base_revision, revision });
    const onTagChanges = () => tagsChanged();
    const onTagOrderSettled = () => send({ type: 'tag-order-settled' });
    const onTagMoveFailed = (/** @type {object} */ payload, /** @type {{ delivered?: boolean }} */ ack) => {
        send({ type: 'tag-move-failed', ...payload });
        if (ack) ack.delivered = true;
    };
    const onViewsChanged = (/** @type {string} */ handle) => {
        if (handle === store.handle) viewsChanged();
    };

    /** @type {[{ on: Function, off: Function }, string, Function][]} */
    const listeners = [
        [store.events, 'commit', onCommit],
        [store.events, 'greeting-edited', onGreetingEdited],
        [lib.tags, 'tag-changes', onTagChanges],
        [lib.tags, 'tag-order-settled', onTagOrderSettled],
        [lib.tags, 'tag-move-failed', onTagMoveFailed],
        [savedViewsEvents, 'changed', onViewsChanged],
    ];
    for (const [emitter, event, listener] of listeners) emitter.on(event, listener);
    return {
        close() {
            for (const [emitter, event, listener] of listeners) emitter.off(event, listener);
            for (const each of [changed, tagsChanged, assignmentsChanged, viewsChanged]) each.cancel();
        },
    };
}
