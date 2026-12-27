/** A POST of JSON to one of the server's HTTP routes, for what has no action on the connection yet. */
export type Post = (route: string, body?: unknown) => Promise<Response>;

/** `headers`: of a request for the session that acts now. */
export function poster(headers: () => Record<string, string>): Post {
    return (route, body = {}) =>
        // oxlint-disable-next-line no-restricted-globals -- routes that have no action on the connection
        fetch(route, {
            method: 'POST',
            headers: { ...headers(), 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            cache: 'no-cache',
        });
}

/** The answer's JSON; rejects with the server's `error`, else with the status. */
export async function answerOf<T>(response: Response): Promise<T> {
    const answer = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
    if (response.ok && answer !== null) return answer;
    const why = answer?.error;
    throw new Error(typeof why === 'string' ? why : `HTTP ${response.status}`);
}
