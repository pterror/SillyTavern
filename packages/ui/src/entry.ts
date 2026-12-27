import { connect, start } from './main.tsx';
import type { Connected, NewUi } from './main.tsx';

// What the page loads: it starts the app. The exports are for scripts run in the page, which the browser tests are.

const state: { connected: Connected | null; ui: NewUi | null } = { connected: null, ui: null };

/** Settles once the page is drawn; rejects if the app didn't start. */
export const ready: Promise<void> = (async () => {
    state.connected = await connect();
    state.ui = start(state.connected);
})();

const whenConnected = (): Connected => {
    if (state.connected === null) throw new Error('The page has not connected yet.');
    return state.connected;
};

/** What the window has from `connect`; reading it before the server answered throws. */
export const connected: Pick<Connected, 'session' | 'device'> = {
    get session() {
        return whenConnected().session;
    },
    get device() {
        return whenConnected().device;
    },
};

export function newUi(): NewUi {
    if (state.ui === null) throw new Error('The page has not finished loading.');
    return state.ui;
}

/** The session of the tab with messages active last, else the window's. */
export function actingSession(): string {
    const { session } = connected;
    return state.ui?.acting() ?? session.lastChat() ?? session.home();
}

/** The headers of a JSON request to the server for the acting session. */
export function getRequestHeaders({ omitContentType = false } = {}): Record<string, string> {
    return {
        ...(omitContentType ? {} : { 'Content-Type': 'application/json' }),
        ...connected.session.headers(actingSession()),
    };
}

export const codemirrorView = () => import('@codemirror/view');
