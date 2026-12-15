import { characterToEntity, createCharacterList, groupToEntity } from './character-list.js';
import { viewHandle } from './view-state.js';
import { buildAvatarList } from '../script.js';
import { flashHighlight } from './utils.js';
import { newUi } from './new-ui-page.js';
import { t } from './i18n.js';

// The old page's side of the Characters page tab (packages/areas/characters): each tab's list, made and drawn here
// as the drawer's is, and the header buttons, which run what the drawer's run.

/** @typedef {import('/ui/entry.js').StartOptions['characters']} CharactersOldPage */
/** @typedef {Parameters<CharactersOldPage['run']>[0]} Action */
/** @typedef {import('./character-list.js').CharacterList} CharacterList */

/** @type {Record<Action, string>} the drawer's header button each action clicks */
const DRAWER_BUTTONS = {
    create: '#rm_button_create',
    import: '#character_import_button',
    externalImport: '#external_import_button',
    newGroup: '#rm_button_group_chats',
    tags: '#rm_button_bar .tags_view',
};

/** How long a reveal waits for the tab it opened to draw its list. */
const MOUNT_WAIT_MS = 10000;

let lists = 0;

/** @type {Map<string, { list: CharacterList, tab: string, started: Promise<void> }>} the tabs' lists, by session */
const mounted = new Map();
/** @type {Map<string, Set<() => void>>} who waits for a session's list to be drawn */
const waiting = new Map();

/**
 * The session of the tab whose header button started what may be revealed next (an import, a new group), until it is
 * revealed, the tab closes or the drawer's own button is pressed.
 * @type {string | null}
 */
let startedFrom = null;

document.addEventListener('click', (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    if (event.target.closest(Object.values(DRAWER_BUTTONS).join(', '))) startedFrom = null;
}, { capture: true });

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

/** @type {CharactersOldPage} */
export const charactersPage = {
    mount(hosts, { session, tab, root, grid }) {
        const list = createCharacterList({
            view: viewHandle('character_list', { session }),
            idPrefix: `characters-${++lists}`,
            showFavs: favs => showFavs(hosts.favs, favs),
            showGrid: grid,
        });
        list.mount(hosts, { commandTarget: root });
        const started = list.start().catch(error => console.error('[characters] The page\'s list did not start:', error));
        mounted.set(session, { list, tab, started });
        for (const resolve of waiting.get(session) ?? []) resolve();
        waiting.delete(session);
        return {
            shown: () => list.onVisible(),
            toggleGrid: () => list.toggleGrid(),
            dispose() {
                if (mounted.get(session)?.list === list) mounted.delete(session);
                if (startedFrom === session) startedFrom = null;
                list.dispose();
            },
        };
    },
    run(action, session) {
        if (action !== 'tags') startedFrom = session;
        const button = document.querySelector(DRAWER_BUTTONS[action]);
        if (button instanceof HTMLElement) button.click();
    },
};

/**
 * Takes the session of the tab whose header button started what is to be revealed now; null when the drawer's did, or
 * nothing did.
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
 * Shows a row in a Characters tab and flashes it: in the tab of `session` if it is open, else in the tab of the page the
 * user was in last, or a new one.
 * @param {(entity: import('./character-list.js').Entity) => boolean} isEntity
 * @param {{ session?: string | null }} [where]
 * @returns {Promise<boolean>} whether the row was shown
 */
export async function revealInCharactersPage(isEntity, { session = null } = {}) {
    let shown = session === null ? undefined : mounted.get(session);
    if (shown) {
        const rejected = await newUi().tabs.activate(shown.tab);
        if (rejected !== null) console.warn('[characters] The tab was not shown:', rejected);
    } else {
        const opened = await newUi().tabs.openPage('characters');
        if ('error' in opened) {
            toastr.warning(opened.error);
            return false;
        }
        if (!(await whenMounted(opened.session))) return false;
        shown = mounted.get(opened.session);
    }
    if (!shown) return false;
    await shown.started;
    const row = await shown.list.reveal(isEntity);
    if (!row) return false;
    flashHighlight($(row), 5000);
    return true;
}
