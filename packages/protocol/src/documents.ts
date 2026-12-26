import * as v from 'valibot';

// A shared document: user text saved as it is typed, by edits with ids, rebased onto what others wrote meanwhile, and
// undone on the server. The page's writer is `@st/page/shared-document`, the server's `@st/server-ui/documents`.

// One replacement; `from`/`to` are offsets in the text it applies to, `deleted` the removed text (`src/draft-merge.js`).
export const draftChange = v.object({
    from: v.pipe(v.number(), v.integer(), v.minValue(0)),
    to: v.pipe(v.number(), v.integer(), v.minValue(0)),
    insert: v.string(),
    deleted: v.string(),
});
export type DraftChange = v.InferOutput<typeof draftChange>;

// A write's entries: `text`, whose base is `text` with `changes` undone, and `change`, the page's id for the newest
// edit in it, reported in an edits view's `includes` once stored. Stored as is if the part still equals the base,
// merged if the edits touch different text, else refused as stale. `edit`: the page's id for the editing the write is part
// of, from when the user began until they finished or canceled it; what the part was as it began is kept, to be put back.
export const documentWrite = {
    text: v.string(),
    changes: v.array(draftChange),
    change: v.pipe(v.string(), v.minLength(1)),
    edit: v.optional(v.pipe(v.string(), v.minLength(1))),
};
export type DocumentWrite = { text: string; changes: DraftChange[]; change: string; edit?: string | undefined };

// Takes back all that the writes of `edit` did to a part, and leaves what others wrote meanwhile. `change`: the page's id
// for its newest edit, stored or not; it is reported as included, so that the page's editor drops what it holds.
export const documentCancel = {
    edit: v.pipe(v.string(), v.minLength(1)),
    change: v.optional(v.pipe(v.string(), v.minLength(1))),
};
export type DocumentCancel = { edit: string; change?: string | undefined };
// `overwrote`: others had changed what the editing changed, and that went too. Undo brings it back.
export type CancelOutcome = { overwrote: boolean };

// `stored`: the stored text, including the write. `stale`: the write was refused; the current text, onto which the
// page rebases and retries. `blank`, `same`: the part's rules refused the text (empty, or the text of part `same`);
// the page keeps it as an unsaved draft.
export type WriteOutcome = { stored: string } | { stale: string } | { blank: true } | { same: number };
