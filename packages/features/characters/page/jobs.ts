import { createEffect, createSignal } from 'solid-js';
import type { AppClient, AppNotices } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { JOBS_VIEW } from '../protocol.ts';
import type { Job, JobKind, JobsView, NewCharacter } from '../protocol.ts';

/** `1` for one, `n` for others. */
const amount = (count: number, one: Text, others: Text): Text => (count === 1 ? one : others);

export const importedText = ({ name, tagged }: NewCharacter, isReplaced: boolean): Text => {
    if (isReplaced)
        return tagged ? text`Replaced character “${name}” (tags imported)` : text`Replaced character “${name}”`;
    return tagged ? text`Imported character “${name}” (tags imported)` : text`Imported character “${name}”`;
};
export const alreadyText = (count: number): Text =>
    amount(
        count,
        text`Skipped a character that is in your library already.`,
        text`Skipped ${count} characters that are in your library already.`,
    );
export const greetingsText = (count: number): Text =>
    amount(
        count,
        text`A greeting was in the card twice; one of the two was kept.`,
        text`${count} greetings were in the cards more than once; one of each was kept.`,
    );

export type Failure = { name: Data; reason: string };
/** What failed, one to a line. `count`: with those that `failures` leaves out. */
export const failureLines = (failures: readonly Failure[], count: number): Text => {
    const lines = failures.map(({ name, reason }) => `${name}: ${reason}`).join('\n') as Data;
    return count > failures.length ? text`${lines}\nand ${count - failures.length} more` : text`${lines}`;
};

const PROGRESS: Record<JobKind, (done: number, total: number) => Text> = {
    favorite: (done, total) => text`Changing favorites… ${done} of ${total}`,
    duplicate: (done, total) => text`Duplicating characters… ${done} of ${total}`,
    persona: (done, total) => text`Putting characters in Personas… ${done} of ${total}`,
    tagAdd: (done, total) => text`Adding tags… ${done} of ${total}`,
    tagRemove: (done, total) => text`Removing tags… ${done} of ${total}`,
    tagReset: (done, total) => text`Removing tags… ${done} of ${total}`,
    download: (done, total) => text`Importing from the web… ${done} of ${total}`,
    lorebooks: () => text`Getting the lorebooks this character links to…`,
};

/** What went well and isn't seen by itself. */
function doneTexts({
    kind,
    done,
    failed,
    already,
    imported,
    replaced,
    last,
    droppedGreetings,
    lorebooks,
}: Job): Text[] {
    const texts: Text[] = [];
    if (kind === 'persona') {
        const put = done - failed - already;
        if (put > 0) texts.push(amount(put, text`1 is in Personas now.`, text`${put} are in Personas now.`));
        if (already > 0)
            texts.push(amount(already, text`1 was in Personas already.`, text`${already} were in Personas already.`));
        return texts;
    }
    if (last && imported === 1) texts.push(importedText(last, replaced));
    else if (imported > 0) texts.push(text`Imported ${imported} characters`);
    if (kind === 'download') {
        if (already > 0) texts.push(alreadyText(already));
        if (droppedGreetings > 0) texts.push(greetingsText(droppedGreetings));
    }
    if (lorebooks > 0) texts.push(amount(lorebooks, text`Imported a lorebook`, text`Imported ${lorebooks} lorebooks`));
    return texts;
}

const stoppedText = (left: number): Text =>
    amount(
        left,
        text`The server stopped before the end. The last one was not done.`,
        text`The server stopped before the end. ${left} were not done.`,
    );

/**
 * Tells what the server is doing with characters by itself, and what came of it. `finished`: told of each job that is
 * over. `home`: the window's.
 */
export function watchJobs(options: { home: AppClient; notices: AppNotices; finished: (job: Job) => void }): void {
    const { home, notices, finished } = options;
    const view = home.view<JobsView>(JOBS_VIEW);
    // Those seen running, until they are over. `close`: of the notice, once there is one.
    const running = new Map<string, { update: (job: Job) => void; job: () => Job; close: (() => void) | null }>();
    const told = new Map<string, () => void>();
    const dismiss = (job: string) => void home.send('characters.dismissJob', { job });

    const showProgress = (seen: Job) => {
        const [job, update] = createSignal(seen);
        running.set(seen.id, { update: (next) => void update(() => next), job, close: null });
    };
    const over = (job: Job) => {
        running.get(job.id)?.close?.();
        running.delete(job.id);
        finished(job);
        for (const each of doneTexts(job)) notices.show({ tone: 'ok', text: each });
        const { id, state, failures, failed, total, done } = job;
        const problems: Text[] = [
            ...(failed > 0 ? [text`These were not done:\n${failureLines(failures, failed)}`] : []),
            ...(state === 'stopped' ? [stoppedText(total - done)] : []),
        ];
        if (problems.length === 0) {
            told.set(id, () => {});
            dismiss(id);
            return;
        }
        const closing = problems.map((problem) =>
            notices.show({ tone: 'error', text: problem, lasting: true, onClose: () => dismiss(id) }),
        );
        told.set(id, () => {
            for (const close of closing) close();
        });
    };

    createEffect(
        () => {
            const now = view();
            return now && { run: now.run, jobs: Object.values(now.jobs).map((job) => ({ ...job })) };
        },
        (now, before) => {
            if (!now) return;
            const ids = new Set(now.jobs.map(({ id }) => id));
            for (const [id, { job, close }] of [...running]) {
                if (ids.has(id)) continue;
                running.delete(id);
                close?.();
                // Another window told of it, unless it went with the server.
                if (before?.run === now.run) continue;
                const { total, done } = job();
                notices.show({ tone: 'error', text: stoppedText(total - done), lasting: true });
            }
            for (const [id, close] of [...told]) {
                if (ids.has(id)) continue;
                told.delete(id);
                close();
            }
            for (const job of now.jobs) {
                if (told.has(job.id)) continue;
                const seen = running.get(job.id);
                if (job.state !== 'running') over(job);
                else if (!seen) showProgress(job);
                else {
                    seen.update(job);
                    // What is over soon isn't told of while it runs.
                    seen.close ??= notices.show({
                        tone: 'info',
                        lasting: true,
                        get text() {
                            const { kind, done, total } = seen.job();
                            return PROGRESS[kind](done, total);
                        },
                    });
                }
            }
        },
    );
}
