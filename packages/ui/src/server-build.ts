import type { AppNotices } from '@st/page/app';
import { text } from '@st/protocol/text';

// A page loaded before the server was updated may send what the new server misreads. The server names its build on
// every `/api` answer (`X-ST-Build`) and the page has its own in `<meta name="st-build">`: once they differ, the page
// says so and writes nothing more over HTTP.

const BUILD_HEADER = 'X-ST-Build';
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CHECK_INTERVAL_MS = 10_000;
const LOAD_FAILURE = /dynamically imported module|Importing a module script failed/i;

class PageOutdatedError extends Error {
    constructor() {
        super('SillyTavern was updated. Reload the page to save changes.');
        this.name = 'PageOutdatedError';
    }
}

export function watchServerBuild(view: Window, notices: AppNotices): void {
    const { document } = view;
    const ownBuild = () => document.querySelector('meta[name="st-build"]')?.getAttribute('content') ?? '';
    const sent = view.fetch.bind(view);
    let outdated = false;
    let checked = -Infinity;

    const take = (build: string | null) => {
        const own = ownBuild();
        if (outdated || own === '' || build === null || build === '' || build === own) return;
        outdated = true;
        document.body.dataset['frontendOutdated'] = 'true';
        notices.show({
            tone: 'warning',
            lasting: true,
            text: text`SillyTavern was updated. Reload to keep going.`,
            action: { label: text`Reload`, onPress: () => view.location.reload() },
        });
    };
    const isApiWrite = (method: string, url: string) => {
        if (!WRITES.has(method.toUpperCase())) return false;
        try {
            const target = new URL(url, view.location.href);
            return target.origin === view.location.origin && target.pathname.startsWith('/api/');
        } catch {
            return false;
        }
    };
    view.fetch = async (input, init) => {
        const request = input instanceof Request ? input : null;
        const url = request === null ? String(input) : request.url;
        if (outdated && isApiWrite(init?.method ?? request?.method ?? 'GET', url)) throw new PageOutdatedError();
        const response = await sent(input, init);
        take(response.headers.get(BUILD_HEADER));
        return response;
    };

    // A file of the page that no longer loads may be one the update replaced.
    const ask = async () => {
        if (outdated || view.performance.now() - checked < CHECK_INTERVAL_MS) return;
        checked = view.performance.now();
        try {
            const response = await sent('/api/frontend/build', { cache: 'no-store' });
            if (response.ok) take(((await response.json()) as { buildId?: string }).buildId ?? null);
        } catch {
            // That the server can't be reached is said by the connection.
        }
    };
    view.addEventListener('unhandledrejection', ({ reason }) => {
        const message = reason instanceof Error ? reason.message : String(reason ?? '');
        if (LOAD_FAILURE.test(message)) void ask();
    });
    view.addEventListener(
        'error',
        ({ target }) => {
            if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) void ask();
        },
        true,
    );
}
