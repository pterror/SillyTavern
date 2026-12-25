import { wordRuns } from '../draft-merge.js';

/**
 * @param {import('./entry-merge.js').FieldConflict} conflict
 * @returns {import('@st/worldbuilding/protocol').ConflictField}
 */
function conflictFieldView({ field, mine, theirs, merged }) {
    /** @type {import('@st/worldbuilding/protocol').ConflictField['diff']} */
    const diff = merged === null ? null : wordRuns(String(mine ?? ''), String(theirs ?? '')).map(run => ({ text: run.text, in: run.in === 'from' ? 'mine' : run.in === 'to' ? 'theirs' : 'both' }));
    return { field, mine: mine ?? null, theirs: theirs ?? null, merged, diff };
}

/**
 * What a page is told about an edit of an entry.
 * @param {string} book
 * @param {string} entry
 * @param {Awaited<ReturnType<import('../world-info-engine.js').WorldInfoEngine['editEntryById']>>} done
 * @returns {import('@st/worldbuilding/server').EntryEditResult}
 */
export function entryEdited(book, entry, done) {
    if (typeof done !== 'object' || !('conflict' in done)) return done;
    return { conflict: { book, entry, version: String(done.conflict.version), fields: done.conflict.fields.map(conflictFieldView) } };
}
