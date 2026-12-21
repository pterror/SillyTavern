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
// merged if the edits touch different text, else refused as stale.
export const documentWrite = {
    text: v.string(),
    changes: v.array(draftChange),
    change: v.pipe(v.string(), v.minLength(1)),
};
export type DocumentWrite = { text: string; changes: DraftChange[]; change: string };

// `stored`: the stored text, including the write. `stale`: the write was refused; the current text, onto which the
// page rebases and retries. `blank`, `same`: the part's rules refused the text (empty, or the text of part `same`);
// the page keeps it as an unsaved draft.
export type WriteOutcome = { stored: string } | { stale: string } | { blank: true } | { same: number };
