import * as v from 'valibot';
import type { DocumentWrite, DraftChange, WriteOutcome } from '@st/protocol/documents';

// The server side of shared documents (`@st/protocol/documents`): writes of a part's text merged with what others
// wrote, and undo and redo per part over the store's history, kept per tab. A feature names its parts and gives the
// store's reads and writes of them (`DocumentPorts`) and where the tab's history lives.

export type Value = string | number | boolean | null;

// Result of a store write. `change`: its history id; null if the part already had the value. `previous`: history id
// of the overwritten value; null if the history doesn't end there, in which case `before` holds the overwritten value.
export type Written = { change: string | null; previous: string | null; value: Value; before?: Value };

// A write the part's own rules refused: the part is gone, the text is blank, or it is the text of part `same`.
export type RuleRefusal = 'gone' | { blank: true } | { same: number };

// The store's reads and writes of one subject's parts (a character's fields and greetings).
export type DocumentPorts = {
    // Writes the part with the value `decide` returns from the current one, in the subject's write lane, recording the
    // tab as the history actor. 'missing': the subject is gone.
    edit(
        part: string,
        decide: (current: Value) => { value: Value } | { refused: Value },
    ): Promise<'missing' | RuleRefusal | { refused: Value } | Written>;
    // The part's value after history change `to` and before change `from`; null if either is gone.
    around(part: string, to: string, from: string): Promise<{ before: Value; after: Value } | null>;
};

// Consecutive writes to one part within this many ms merge into one undo step, as typing does.
export const TYPING_RUN = 1500;
// Max steps a tab keeps in each of undo and redo.
export const STEPS_KEPT = 200;

export const value = v.union([v.string(), v.number(), v.boolean(), v.null()]);

// A run of consecutive history changes `from`..`to` of `field`; `at`: time of the latest (ms). `before`: the value
// before the run, when the history can't provide it (`Written.before`).
export const textStepOf = <F extends v.GenericSchema<unknown, string>>(field: F) =>
    v.object({ field, from: v.string(), to: v.string(), at: v.number(), before: v.optional(value) });
export type TextStep = { field: string; from: string; to: string; at: number; before?: Value | undefined };

// A tab's history: its undo and redo steps (text steps, and any of the feature's own `S`), and per part the newest
// page edit id the stored text contains.
export type History<S extends { field: string }> = {
    undo: (S | TextStep)[];
    redo: (S | TextStep)[];
    includes: Record<string, string>;
};

export type WriteResult = { rejected: 'missing' | 'gone' | 'malformed' } | { outcome: WriteOutcome };
export type SetResult = { rejected: 'missing' | 'gone' } | { stored: Value } | { stale: Value };
export type ReverseReason = 'missing' | 'gone' | 'nothing' | 'history' | 'blank' | 'same' | 'changed';
export type ReverseResult = { rejected: ReverseReason; dropped: boolean } | { done: true };

const same = (a: Value, b: Value) => JSON.stringify(a) === JSON.stringify(b);
const isTextStep = (step: { field: string }): step is TextStep => 'to' in step;
const refusedByRules = (written: unknown): written is RuleRefusal =>
    written === 'gone' ||
    (typeof written === 'object' && written !== null && ('blank' in written || 'same' in written));

// `isText`: whether a part holds text, which undo merges with later edits; a value part is restored only if no one
// changed it since. `read` and `update`: the tab's history, wherever the feature keeps it.
export function sharedDocuments<S extends { field: string }>(options: {
    baseOf(text: string, changes: DraftChange[]): string | null;
    mergeApart(base: string, current: string, saved: string): string | null;
    isText(part: string): boolean;
    read(session: string): History<S> | null;
    update(session: string, change: (now: History<S>) => History<S>): void;
}) {
    // Serializes a session's actions, so each sees undo/redo as the previous one left them.
    const lanes = new Map<string, Promise<unknown>>();
    const inLane = <T>(session: string, run: () => Promise<T>): Promise<T> => {
        const result = (lanes.get(session) ?? Promise.resolve()).then(run, run);
        const settled = result.catch(() => {});
        lanes.set(session, settled);
        void settled.then(() => {
            if (lanes.get(session) === settled) lanes.delete(session);
        });
        return result;
    };

    const kept = <T>(steps: T[]) => steps.slice(-STEPS_KEPT);
    // A new step on a part clears that part's redo steps only.
    const redoWithout = (now: History<S>, field: string) => now.redo.filter((each) => each.field !== field);
    // Records `step` as the newest undo step.
    const stepped = (now: History<S>, step: S): History<S> => ({
        ...now,
        undo: kept([...now.undo, step]),
        redo: redoWithout(now, step.field),
    });

    // Records a write as an undo step; with `run`, extends the top step if it continues the same typing run.
    const written = (now: History<S>, field: string, write: Written, run: boolean): History<S> => {
        if (write.change === null) return now;
        const at = Date.now();
        const top = now.undo.at(-1);
        const redo = redoWithout(now, field);
        const continues = top !== undefined && isTextStep(top) && top.field === field && write.previous === top.to;
        if (run && continues && at - top.at < TYPING_RUN) {
            return { ...now, undo: [...now.undo.slice(0, -1), { ...top, to: write.change, at }], redo };
        }
        const made: TextStep = {
            field,
            from: write.change,
            to: write.change,
            at,
            ...(write.before === undefined ? {} : { before: write.before }),
        };
        return { ...now, undo: kept([...now.undo, made]), redo };
    };

    // Writes a text part by the write protocol. Call in the session's lane.
    const write = async (
        session: string,
        ports: DocumentPorts,
        part: string,
        payload: DocumentWrite,
    ): Promise<WriteResult> => {
        const { text, changes, change } = payload;
        const base = options.baseOf(text, changes);
        if (base === null) return { rejected: 'malformed' };
        const done = await ports.edit(part, (current) => {
            const now = String(current ?? '');
            if (base === now) return { value: text };
            const merged = options.mergeApart(base, now, text);
            return merged === null ? { refused: now } : { value: merged };
        });
        if (done === 'missing' || done === 'gone') return { rejected: done };
        if ('blank' in done || 'same' in done) return { outcome: done };
        if ('refused' in done) return { outcome: { stale: String(done.refused ?? '') } };
        options.update(session, (now) => {
            const next = written(now, part, done, true);
            return { ...next, includes: { ...next.includes, [part]: change } };
        });
        return { outcome: { stored: String(done.value ?? '') } };
    };

    // Sets a value part from a control that showed `base`; refused unless the part is still `base`. Call in the
    // session's lane.
    const set = async (
        session: string,
        ports: DocumentPorts,
        part: string,
        next: Value,
        base: Value,
    ): Promise<SetResult> => {
        const done = await ports.edit(part, (current) =>
            same(current, base) || same(current, next) ? { value: next } : { refused: current },
        );
        if (done === 'missing') return { rejected: 'missing' };
        if (refusedByRules(done)) return { rejected: 'gone' };
        if ('refused' in done) return { stale: done.refused };
        options.update(session, (now) => written(now, part, done, false));
        return { stored: done.value };
    };

    // Applies the inverse of the newest text step on `part` in `from` over the part's current value, and pushes the
    // re-inverse onto the other stack. `dropped`: the step was taken off, as it can never be reversed now. Call in
    // the session's lane.
    const reverse = async (
        session: string,
        ports: DocumentPorts,
        part: string,
        from: 'undo' | 'redo',
    ): Promise<ReverseResult> => {
        const steps = options.read(session)?.[from] ?? [];
        const at = steps.findLastIndex((each) => each.field === part);
        const taken = steps[at];
        if (taken === undefined || !isTextStep(taken)) return { rejected: 'nothing', dropped: false };
        const without = (now: History<S>): History<S> => ({ ...now, [from]: now[from].toSpliced(at, 1) });
        const around = await ports.around(part, taken.to, taken.from);
        if (around === null) {
            options.update(session, without);
            return { rejected: 'history', dropped: true };
        }
        const before = taken.before === undefined ? around.before : taken.before;
        const { after } = around;
        const done = await ports.edit(part, (current) => {
            if (options.isText(part)) {
                const merged = options.mergeApart(String(after ?? ''), String(current ?? ''), String(before ?? ''));
                return merged === null ? { refused: current } : { value: merged };
            }
            return same(current, after) || same(current, before) ? { value: before } : { refused: current };
        });
        if (done === 'missing') return { rejected: 'missing', dropped: false };
        if (done === 'gone') {
            options.update(session, without);
            return { rejected: 'gone', dropped: true };
        }
        if ('blank' in done) return { rejected: 'blank', dropped: false };
        if ('same' in done) return { rejected: 'same', dropped: false };
        if ('refused' in done) return { rejected: 'changed', dropped: false };
        const other = from === 'undo' ? 'redo' : 'undo';
        const back: TextStep[] =
            done.change === null
                ? []
                : [
                      {
                          field: taken.field,
                          from: done.change,
                          to: done.change,
                          at: Date.now(),
                          ...(done.before === undefined ? {} : { before: done.before }),
                      },
                  ];
        options.update(session, (now) => {
            const left = without(now);
            return { ...left, [other]: kept([...left[other], ...back]) };
        });
        return { done: true };
    };

    // Distinct parts with steps in `steps`, the next to reverse first.
    const newestFirst = (steps: { field: string }[]) => [...new Set(steps.toReversed().map((each) => each.field))];

    return { inLane, kept, redoWithout, stepped, write, set, reverse, newestFirst };
}
