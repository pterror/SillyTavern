// Work that holds a tab's closing, by session: closing deletes the session, and with it the server state its surfaces
// write through (a field writer's pending writes would be refused).
const held = new Map<string, Set<Promise<unknown>>>();

/** The tab of `session` closes only once `run` settles. */
export function holdClosing(session: string, run: Promise<unknown>): void {
    const runs = held.get(session) ?? new Set();
    held.set(session, runs);
    runs.add(run);
    const done = () => {
        runs.delete(run);
        if (runs.size === 0 && held.get(session) === runs) held.delete(session);
    };
    void run.then(done, done);
}

/** Resolves once nothing holds the closing of `sessions`, including what was held while waiting. */
export async function closingSettled(sessions: readonly (string | null)[]): Promise<void> {
    for (;;) {
        const runs = sessions.flatMap((session) => [...(session === null ? [] : (held.get(session) ?? []))]);
        if (runs.length === 0) return;
        await Promise.allSettled(runs);
    }
}
