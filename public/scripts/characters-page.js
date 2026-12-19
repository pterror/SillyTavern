import { characterToEntity, createCharacterList, groupToEntity } from './character-list.js';
import { viewHandle } from './view-state.js';
import { buildAvatarList } from '../script.js';
import { flashHighlight } from './utils.js';
import { newUi } from './new-ui-page.js';
import { t } from './i18n.js';

// The old page's side of the Characters page tab (packages/areas/characters): each tab's list, made and drawn here,
// and what its header buttons run.

/** @typedef {import('/ui/entry.js').StartOptions['characters']} CharactersOldPage */
/** @typedef {Parameters<CharactersOldPage['run']>[0]} Action */
/** @typedef {import('./character-list.js').CharacterList} CharacterList */

/** @type {Partial<Record<Action, (event?: Event) => unknown>>} what each header button runs, as the old page gives it */
const actions = {};

/**
 * Takes what the header buttons run: they live in modules that import this one.
 * @param {Record<Action, (event?: Event) => unknown>} given
 */
export function setCharactersPageActions(given) {
    Object.assign(actions, given);
}

/** How long a reveal waits for the tab it opened to draw its list. */
const MOUNT_WAIT_MS = 10000;

let lists = 0;

/** @type {Map<string, { list: CharacterList, tab: string, started: Promise<void> }>} the tabs' lists, by session */
const mounted = new Map();
/** @type {Map<string, Set<() => void>>} who waits for a session's list to be drawn */
const waiting = new Map();

/**
 * The session of the tab whose header button started what may be revealed next (an import, a new group), until it is
 * revealed or the tab closes.
 * @type {string | null}
 */
let startedFrom = null;

/** @type {string | null} the session of the tab shown, or whose header button was pressed, last */
let usedLast = null;

/**
 * @param {HTMLElement} host
 * @param {Array<{ type: 'character' | 'group', item: any }>} favs
 */
function showFavs(host, favs) {
    if (favs.length === 0) {
        const empty = $('<small><span><i class="fa-solid fa-star"></i>&nbsp;</span></small>');
        empty.children('span').append(document.createTextNode(t`Favorite characters to add them to HotSwaps`));
        $(host).empty().append(empty);
        return;
    }
    const entities = favs.map(({ type, item }) => (type === 'group' ? groupToEntity(item) : characterToEntity(item)));
    buildAvatarList($(host), entities, { interactable: true, highlightFavs: false });
}

/**
 * @param {HTMLElement} element
 * @returns {boolean} whether an open drawer lies over the whole of it. The side drawers are full height once open, but
 *   are asked about as they start to open, while their height still grows from the top: their bottom is not read.
 */
function coveredByDrawer(element) {
    const box = element.getBoundingClientRect();
    return [...document.querySelectorAll('.drawer-content.openDrawer')].some((drawer) => {
        if (getComputedStyle(drawer).visibility === 'hidden') return false;
        const over = drawer.getBoundingClientRect();
        return over.left <= box.left && over.right >= box.right && over.top <= box.top;
    });
}

/** @type {CharactersOldPage} */
export const charactersPage = {
    mount(hosts, { session, tab, root, grid }) {
        const list = createCharacterList({
            view: viewHandle('character_list', { session }),
            idPrefix: `characters-${++lists}`,
            // Covered by a drawer, it is not shown: it refreshes once uncovered, and marks no row read.
            showing: () => hosts.rows.isConnected && hosts.rows.getClientRects().length > 0
                && !coveredByDrawer(hosts.rows),
            showFavs: favs => showFavs(hosts.favs, favs),
            showGrid: grid,
        });
        list.mount(hosts, { region: root });
        const started = list.start().catch(error => console.error('[characters] The page\'s list did not start:', error));
        mounted.set(session, { list, tab, started });
        usedLast = session;
        for (const resolve of waiting.get(session) ?? []) resolve();
        waiting.delete(session);
        return {
            shown() {
                usedLast = session;
                list.onVisible();
            },
            toggleGrid: () => list.toggleGrid(),
            dispose() {
                if (mounted.get(session)?.list === list) mounted.delete(session);
                if (startedFrom === session) startedFrom = null;
                if (usedLast === session) usedLast = null;
                list.dispose();
            },
        };
    },
    run(action, session, event) {
        usedLast = session;
        // A new character opens in its editor's tab, not revealed in the list.
        if (action !== 'tags' && action !== 'create') startedFrom = session;
        void actions[action]?.(event);
    },
};

/**
 * @returns {CharacterList | undefined} the list of the tab whose header button started what is being made, else of the
 *   tab used last
 */
export function charactersPageList() {
    const session = startedFrom ?? usedLast;
    return session === null ? undefined : mounted.get(session)?.list;
}

/**
 * Takes the session of the tab whose header button started what is to be revealed now; null when none did.
 * @returns {string | null}
 */
export function takeCharactersPageStart() {
    const session = startedFrom;
    startedFrom = null;
    return session;
}

/**
 * @param {string} session
 * @returns {Promise<boolean>} whether the session's list is drawn, waiting a while for it
 */
function whenMounted(session) {
    if (mounted.has(session)) return Promise.resolve(true);
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            resolve(mounted.has(session));
        };
        const timer = setTimeout(() => {
            waiting.get(session)?.delete(done);
            done();
        }, MOUNT_WAIT_MS);
        const set = waiting.get(session) ?? new Set();
        set.add(done);
        waiting.set(session, set);
    });
}

/**
 * Shows a Characters tab: the tab of `session` if it is open, else the tab of the page the user was in last, or a new
 * one.
 * @param {{ session?: string | null }} [where]
 * @returns {Promise<{ list: CharacterList, tab: string, started: Promise<void> } | undefined>} its list, once drawn
 */
export async function showCharactersPage({ session = null } = {}) {
    let shown = session === null ? undefined : mounted.get(session);
    if (shown) {
        const rejected = await newUi().tabs.activate(shown.tab);
        if (rejected !== null) console.warn('[characters] The tab was not shown:', rejected);
    } else {
        const opened = await newUi().tabs.openPage('characters');
        if ('error' in opened) {
            toastr.warning(opened.error);
            return undefined;
        }
        if (!(await whenMounted(opened.session))) return undefined;
        shown = mounted.get(opened.session);
    }
    await shown?.started;
    return shown;
}

/**
 * Shows a row in a Characters tab (`showCharactersPage`) and flashes it. A row the tab's search leaves out is shown
 * with the search cleared.
 * @param {(entity: import('./character-list.js').Entity) => boolean} isEntity
 * @param {{ session?: string | null }} [where]
 * @returns {Promise<boolean>} whether the row was shown
 */
export async function revealInCharactersPage(isEntity, where = {}) {
    const shown = await showCharactersPage(where);
    if (!shown) return false;
    let row = await shown.list.reveal(isEntity);
    const view = shown.list.getView();
    if (!row && (view.text !== '' || view.conditions.length > 0)) {
        shown.list.setView({ text: '', conditions: [] });
        // Printed now, not after its pause: a print after the reveal would show the first page.
        await shown.list.print(false);
        row = await shown.list.reveal(isEntity);
    }
    if (!row) return false;
    flashHighlight($(row), 5000);
    return true;
}
