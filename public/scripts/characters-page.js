import { characterToEntity, createCharacterList, groupToEntity } from './character-list.js';
import { viewHandle } from './view-state.js';
import { buildAvatarList } from '../script.js';
import { flashHighlight } from './utils.js';
import { newUi } from './new-ui-page.js';
import { t } from './i18n.js';

// Legacy-page implementation of StartOptions['characters'] for packages/features/characters: one CharacterList per tab
// session, plus the header button actions.

/** @typedef {import('/ui/entry.js').StartOptions['characters']} CharactersOldPage */
/** @typedef {Parameters<CharactersOldPage['run']>[0]} Action */
/** @typedef {import('./character-list.js').CharacterList} CharacterList */

/** @type {Partial<Record<Action, (event?: Event) => unknown>>} header button handlers, set by setCharactersPageActions() */
const actions = {};

/**
 * Registers header button handlers. Injected rather than imported because their modules import this one.
 * @param {Record<Action, (event?: Event) => unknown>} given
 */
export function setCharactersPageActions(given) {
    Object.assign(actions, given);
}

/** How long revealInCharactersPage() waits for a newly opened tab to mount its list. */
const MOUNT_WAIT_MS = 10000;

let lists = 0;

/** @type {Map<string, { list: CharacterList, tab: string, started: Promise<void> }>} by session */
const mounted = new Map();
/** @type {Map<string, Set<() => void>>} whenMounted() resolvers by session */
const waiting = new Map();

/**
 * Session whose header button started an action whose result gets revealed (import, new group). Cleared by
 * takeCharactersPageStart() or when the tab is disposed.
 * @type {string | null}
 */
let startedFrom = null;

/** @type {string | null} session most recently shown or used via a header button */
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
 * @returns {boolean} true if an open drawer covers the element horizontally and from the top. The bottom edge is not
 *   compared because this runs while a side drawer is still animating its height open.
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
            // While covered by a drawer, the list counts as hidden: no rows marked read, refresh once uncovered.
            showing: () => hosts.rows.isConnected && hosts.rows.getClientRects().length > 0
                && !coveredByDrawer(hosts.rows),
            showFavs: favs => showFavs(hosts.favs, favs),
            showGrid: grid,
        });
        list.mount(hosts, { region: root });
        const started = list.start().catch(error => console.error('[characters] list.start() failed:', error));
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
        // 'tags' and 'create' produce no row to reveal ('create' opens the editor tab instead).
        if (action !== 'tags' && action !== 'create') startedFrom = session;
        void actions[action]?.(event);
    },
};

/**
 * @returns {CharacterList | undefined} list of `startedFrom`, else of `usedLast`
 */
export function charactersPageList() {
    const session = startedFrom ?? usedLast;
    return session === null ? undefined : mounted.get(session)?.list;
}

/**
 * Returns and clears `startedFrom`.
 * @returns {string | null}
 */
export function takeCharactersPageStart() {
    const session = startedFrom;
    startedFrom = null;
    return session;
}

/**
 * @param {string} session
 * @returns {Promise<boolean>} true once the session's list mounts; false after MOUNT_WAIT_MS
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
 * Activates the Characters tab for `session` if mounted; otherwise opens a Characters page tab and waits for it.
 * @param {{ session?: string | null }} [where]
 * @returns {Promise<{ list: CharacterList, tab: string, started: Promise<void> } | undefined>} resolved after list.start()
 */
export async function showCharactersPage({ session = null } = {}) {
    let shown = session === null ? undefined : mounted.get(session);
    if (shown) {
        const rejected = await newUi().tabs.activate(shown.tab);
        if (rejected !== null) console.warn('[characters] tabs.activate rejected:', rejected);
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
 * Scrolls to and flashes the first row matching `isEntity` in a Characters tab (see showCharactersPage). Clears the
 * search if it filters the row out.
 * @param {(entity: import('./character-list.js').Entity) => boolean} isEntity
 * @param {{ session?: string | null }} [where]
 * @returns {Promise<boolean>} false if no row matched
 */
export async function revealInCharactersPage(isEntity, where = {}) {
    const shown = await showCharactersPage(where);
    if (!shown) return false;
    let row = await shown.list.reveal(isEntity);
    const view = shown.list.getView();
    if (!row && (view.text !== '' || view.conditions.length > 0)) {
        shown.list.setView({ text: '', conditions: [] });
        // Print immediately: a delayed print landing after reveal() would jump back to the first page.
        await shown.list.print(false);
        row = await shown.list.reveal(isEntity);
    }
    if (!row) return false;
    flashHighlight($(row), 5000);
    return true;
}
