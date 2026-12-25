import type { ActionResult } from '@st/page/client';
import type { Deleted, PutIn } from '../protocol.ts';
import type { Wb } from './context.ts';
import { fill } from './format.ts';

type EntryAt = { book: string; entry: string };

/** Puts an entry in another world, too or, with `isMoved`, instead, and offers to undo it. */
export async function putInWorld(
    wb: Wb,
    t: (text: string) => string,
    { at, label, to, isMoved }: { at: EntryAt; label: string; to: { book: string; name: string }; isMoved: boolean },
): Promise<void> {
    const type = isMoved ? 'worldbuilding.moveEntryToWorld' : 'worldbuilding.putEntryInWorld';
    const done = await wb.act(type, { ...at, toBook: to.book });
    const put = done.ok ? (done.outcome as PutIn | undefined) : undefined;
    if (!put) return;
    const notice = fill(isMoved ? t('Moved ${0} to ${1}') : t('Put ${0} in ${1} too'), label, to.name);
    wb.showUndo(notice, () => void wb.act('worldbuilding.undoPutIn', put.putIn));
}

/** Offers to undo that an entry was deleted or taken out; `notice` has `${0}` for its label. */
export function offerUndo(wb: Wb, done: ActionResult, notice: string): void {
    const deletion = done.ok ? (done.outcome as Deleted | undefined) : undefined;
    if (!deletion) return;
    const { book, set, one } = deletion.deleted;
    wb.showUndo(fill(notice, one?.text ?? ''), () => void wb.act('worldbuilding.undoDelete', { book, set }));
}
