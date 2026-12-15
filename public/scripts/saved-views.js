import { contentHashOf } from './hash-utils.js';

// The keys of a list's view settings keeping the saved view in use: its id and name, the changes made to it unsaved
// (`{ id, view }`) and the view as last applied (`{ id, name, view }`).
const CURRENT_ID_KEY = 'view_id';
const CURRENT_NAME_KEY = 'view_name';
const DRAFT_KEY = 'view_draft';
const APPLIED_VIEW_KEY = 'view_applied';
const PAGE_SIZE = 50;

/** @typedef {{ id: string, name: string, view: import('./character-view.js').CharacterView }} SavedView */

/**
 * @typedef {object} FolderQueries
 * @property {(term: string, cursor: string | null) => Promise<{ rows: OpenFolder[], cursor: string | null } | null>} list
 * @property {(id: string) => Promise<OpenFolder | null | undefined>} get
 */

/**
 * @typedef {{ id: string, name: string, thing?: string }} OpenFolder `thing`: its tag's, which its look is drawn by
 */

/**
 * @typedef {object} SavedViewsDeps
 * @property {() => import('./character-view.js').CharacterView} getView
 * @property {(view: import('./character-view.js').CharacterView) => void} setView
 * @property {(a: any, b: any) => boolean} sameView
 * @property {() => Record<string, string>} headers
 * @property {import('./view-state.js').ViewStore} storage the list's view settings, by key
 * @property {(strings: TemplateStringsArray, ...values: any[]) => string} translate
 * @property {FolderQueries} folders
 * @property {(id: string, view: import('./character-view.js').CharacterView | null) => void} pinView
 * @property {(state: object) => void} publish draws the picker's state, once the list's controls are drawn
 */

const FOLDER_VIEW_PREFIX = 'folder:';

/** @param {string|null} id */
function isFolderViewId(id) {
    return typeof id === 'string' && id.startsWith(FOLDER_VIEW_PREFIX);
}

/** @type {Set<{ changed: () => Promise<void> }>} each list's saved views */
const pickers = new Set();

/**
 * A list's saved views: the one in use, its unsaved changes and the picker.
 * @param {SavedViewsDeps} deps
 */
export function createSavedViews(deps) {
    const t = deps.translate;

    /**
     * @param {{ id: string, name: string }} folder
     * @returns {SavedView}
     */
    function folderView(folder) {
        return { id: `${FOLDER_VIEW_PREFIX}${folder.id}`, name: folder.name, view: fullView({ tags: { include: [folder.id] } }) };
    }

    /** @type {OpenFolder[]} */
    let loadedFolders = [];
    let foldersCursor = /** @type {string|null} */ (null);

    /** @type {string|null} */
    let currentId = null;
    let appliedView = null;
    /** @type {{ target: SavedView|null }|null} */
    let pendingSwitch = null;
    let restored = false;
    let savedApplied = /** @type {SavedView|null} */ (null);
    let draftAtLoad = /** @type {{ id: string|null, view: object } | null} */ (null);
    let draftAppliedAtLoad = false;
    /** @type {SavedView[]} */
    let loaded = [];
    let nextCursor = /** @type {string|null} */ (null);
    let firstPageOnly = false;
    let listedFilter = '';
    let filterText = '';

    let popover = false;
    let currentName = '';

    async function call(route, body) {
        try {
            const response = await fetch(`/api/views/${route}`, { method: 'POST', headers: deps.headers(), body: JSON.stringify(body) });
            if (response.status === 404) return { notFound: true };
            if (!response.ok) return null;
            return await response.json();
        } catch (error) {
            console.error(`[views] ${route} failed:`, error);
            return null;
        }
    }

    /**
     * @param {string} key
     * @returns {any} null when nothing states it
     */
    function safeGet(key) {
        return deps.storage.get(key) ?? null;
    }

    /**
     * @param {string} key
     * @param {unknown} value null takes the statement back
     */
    function safeSet(key, value) {
        deps.storage.set(key, value === null ? undefined : value);
    }

    /** @param {any} view */
    function fullView(view) {
        const current = deps.getView();
        return {
            text: typeof view?.text === 'string' ? view.text : '',
            conditions: Array.isArray(view?.conditions) ? view.conditions : [],
            tags: {
                include: Array.isArray(view?.tags?.include) ? view.tags.include : [],
                exclude: Array.isArray(view?.tags?.exclude) ? view.tags.exclude : [],
                mode: view?.tags?.mode === 'or' ? 'or' : 'and',
            },
            fav: typeof view?.fav === 'boolean' ? view.fav : undefined,
            group: typeof view?.group === 'boolean' ? view.group : undefined,
            ranges: view?.ranges && typeof view.ranges === 'object' ? view.ranges : undefined,
            sort: view?.sort && typeof view.sort === 'object' ? view.sort : current.sort,
            folderCase: typeof view?.folderCase === 'string' && view.folderCase ? view.folderCase : 'none',
        };
    }

    function allCharactersView() {
        return fullView({});
    }

    function baseView() {
        return currentId && appliedView ? appliedView : allCharactersView();
    }

    function hasUnsavedViewChanges() {
        return !deps.sameView(deps.getView(), baseView());
    }

    function publish() {
        deps.publish({
            current: currentId, name: currentId ? currentName || safeGet(CURRENT_NAME_KEY) || t`Saved view` : t`All characters`,
            dirty: restored && hasUnsavedViewChanges(), pending: pendingSwitch !== null, open: popover,
            filter: filterText, views: loaded.map(({ id, name }) => ({ id, name })), folders: loadedFolders,
            more: nextCursor !== null, moreFolders: foldersCursor !== null,
        });
    }

    function refreshSavedViewState() {
        if (restored) safeSet(DRAFT_KEY, hasUnsavedViewChanges() ? { id: currentId, view: deps.getView() } : null);
        publish();
    }

    function setCurrent(id, name) {
        currentId = id;
        safeSet(CURRENT_ID_KEY, id);
        safeSet(CURRENT_NAME_KEY, id ? name : null);
        keepCurrentView(name);
        drawPicker(name);
    }

    /**
     * @param {string} [name]
     */
    function keepCurrentView(name = safeGet(CURRENT_NAME_KEY) ?? '') {
        safeSet(APPLIED_VIEW_KEY, currentId && appliedView ? { id: currentId, name, view: appliedView } : null);
    }

    /** @param {string} [name] */
    function drawPicker(name) {
        currentName = currentId ? name ?? safeGet(CURRENT_NAME_KEY) ?? t`Saved view` : t`All characters`;
        publish();
    }

    function applyView(saved) {
        const view = saved ? fullView(saved.view) : allCharactersView();
        appliedView = saved ? view : null;
        setCurrent(saved ? saved.id : null, saved ? saved.name : t`All characters`);
        deps.setView(view);
        if (saved && !isFolderViewId(saved.id)) deps.pinView(saved.id, view);
        refreshSavedViewState();
    }

    /**
     * @param {SavedView|null} target
     */
    function switchTo(target) {
        if ((target?.id ?? null) !== currentId && hasUnsavedViewChanges()) {
            pendingSwitch = { target };
            drawUnsavedBar();
            return;
        }
        closePopover();
        applyView(target);
    }

    /** @returns {Promise<boolean>} */
    async function saveCurrent() {
        if (!currentId || isFolderViewId(currentId)) return false;
        const savedView = await call('change', { id: currentId, view: deps.getView() });
        if (!savedView || savedView.notFound) {
            toastr.error(t`The view could not be saved.`);
            return false;
        }
        appliedView = fullView(savedView.view);
        setCurrent(savedView.id, savedView.name);
        deps.pinView(savedView.id, appliedView);
        refreshSavedViewState();
        return true;
    }

    function discardChanges() {
        deps.setView(baseView());
        refreshSavedViewState();
    }

    async function readFolders(more) {
        const term = filterText;
        const page = await deps.folders.list(term, more ? foldersCursor : null);
        if (term !== filterText) return true;
        if (!page) return false;
        loadedFolders = more ? [...loadedFolders, ...page.rows] : page.rows;
        foldersCursor = page.cursor;
        return true;
    }

    /** @param {boolean} more */
    async function readViews(more) {
        const sameList = !more && listedFilter === filterText && firstPageOnly;
        const term = filterText;
        const viewList = await call('list', { contains: term, limit: PAGE_SIZE, cursor: more ? nextCursor : undefined, known: sameList ? contentHashOf(loaded) : undefined });
        if (term !== filterText) return true;
        if (!viewList || viewList.notFound) return false;
        listedFilter = term;
        if (viewList.unchanged) return true;
        loaded = more ? [...loaded, ...viewList.views] : viewList.views;
        nextCursor = viewList.cursor ?? null;
        firstPageOnly = !more;
        const current = loaded.find(view => view.id === currentId);
        if (current) setCurrent(current.id, current.name);
        return true;
    }

    async function moveView(saved, anchor, side) {
        const viewMove = await call('move', { id: saved.id, anchor: anchor.id, side });
        if (!viewMove || viewMove.notFound) toastr.error(t`The view could not be moved.`);
        await refreshPopover();
    }

    function drawUnsavedBar() {
        if (!hasUnsavedViewChanges()) pendingSwitch = null;
        publish();
    }

    function closePopover() {
        popover = false;
        pendingSwitch = null;
        publish();
    }

    async function refreshPopover() {
        const [views, folders] = await Promise.all([readViews(false), readFolders(false)]);
        if (!views) toastr.error(t`Views could not be loaded.`);
        if (!folders) toastr.error(t`Folders could not be loaded.`);
        publish();
    }

    function finishSwitch() {
        const target = pendingSwitch?.target ?? null;
        pendingSwitch = null;
        closePopover();
        applyView(target);
    }

    const ports = {
        async open() { popover = true; publish(); await refreshPopover(); },
        close: closePopover,
        choose(id) {
            let target = null;
            if (id?.startsWith(FOLDER_VIEW_PREFIX)) {
                const folder = loadedFolders.find(folder => `${FOLDER_VIEW_PREFIX}${folder.id}` === id);
                if (!folder) return;
                target = folderView(folder);
            } else if (id !== null) {
                target = loaded.find(view => view.id === id);
                if (!target) return;
            }
            switchTo(target);
        },
        async search(term) { filterText = term.trim(); await refreshPopover(); },
        async more(folders) { if (folders) await readFolders(true); else await readViews(true); publish(); },
        async save(name) {
            if (name === undefined) {
                if (await saveCurrent() && pendingSwitch) finishSwitch();
                return;
            }
            if (!name.trim()) return;
            const savedView = await call('create', { name: name.trim(), view: deps.getView() });
            if (!savedView || savedView.notFound) { toastr.error(t`The view could not be saved.`); return; }
            appliedView = fullView(savedView.view);
            setCurrent(savedView.id, savedView.name);
            deps.pinView(savedView.id, appliedView);
            refreshSavedViewState();
            const target = pendingSwitch ? pendingSwitch.target : undefined;
            pendingSwitch = null;
            closePopover();
            if (target !== undefined) applyView(target);
        },
        discard() { if (pendingSwitch) finishSwitch(); else discardChanges(); },
        keep() { pendingSwitch = null; closePopover(); },
        async rename(id, name) {
            if (!name) return;
            const savedView = await call('change', { id, name });
            if (!savedView || savedView.notFound) toastr.error(t`The view could not be renamed.`);
            else if (id === currentId) setCurrent(id, savedView.name);
            await refreshPopover();
        },
        async remove(id) {
            const deletion = await call('delete', { id });
            if (!deletion) toastr.error(t`The view could not be deleted.`);
            else { deps.pinView(id, null); if (id === currentId) setCurrent(null, t`All characters`); }
            await refreshPopover();
        },
        async move(id, direction) {
            const index = loaded.findIndex(view => view.id === id);
            const saved = loaded[index], anchor = loaded[index + direction];
            if (saved && anchor) await moveView(saved, anchor, direction < 0 ? 'before' : 'after');
        },
    };

    /** The saved views changed elsewhere: the picker and the view in use are read again. */
    async function changed() {
        if (popover) await refreshPopover();
        if (!currentId || isFolderViewId(currentId)) return;
        const savedView = await call('get', { id: currentId });
        if (!savedView) return;
        if (savedView.notFound) {
            deps.pinView(currentId, null);
            appliedView = null;
            setCurrent(null, t`All characters`);
            refreshSavedViewState();
            toastr.info(t`The view you were using was deleted.`);
            return;
        }
        const saved = fullView(savedView.view);
        setCurrent(savedView.id, savedView.name);
        if (appliedView && !deps.sameView(appliedView, saved)) {
            const unchanged = deps.sameView(appliedView, deps.getView());
            appliedView = saved;
            keepCurrentView(savedView.name);
            deps.pinView(savedView.id, saved);
            if (unchanged) deps.setView(saved);
        }
        refreshSavedViewState();
    }

    /** Applies the view in use as the view settings keep it, and its unsaved changes, before the server is asked. */
    function apply() {
        currentId = safeGet(CURRENT_ID_KEY);
        draftAtLoad = readDraft();
        const kept = readSavedView();
        if (kept && kept.id === currentId) {
            savedApplied = kept;
            applyView(kept);
        } else {
            drawPicker();
        }
        if (draftAtLoad && draftAtLoad.id === currentId) {
            draftAppliedAtLoad = true;
            deps.setView(fullView(draftAtLoad.view));
        }
    }

    /** @returns {SavedView|null} */
    function readSavedView() {
        const kept = safeGet(APPLIED_VIEW_KEY);
        return kept && typeof kept.id === 'string' && kept.view && typeof kept.view === 'object' ? kept : null;
    }

    /** Reads the view in use from the server, applying it again (and its unsaved changes) where it changed. */
    async function restore() {
        const draft = savedApplied || draftAppliedAtLoad ? draftAtLoad : readDraft();
        const showing = savedApplied;
        savedApplied = null;
        let reapplied = !draftAppliedAtLoad;
        draftAppliedAtLoad = false;
        const reapply = (/** @type {SavedView} */ saved) => {
            if (showing && showing.id === saved.id && showing.name === saved.name && deps.sameView(fullView(showing.view), fullView(saved.view))) return;
            reapplied = true;
            applyView(saved);
        };
        if (isFolderViewId(currentId)) {
            const folder = await deps.folders.get(currentId.slice(FOLDER_VIEW_PREFIX.length));
            if (folder === undefined) {
                toastr.warning(t`The folder you were looking at could not be loaded. The list shows all characters until it can be.`);
                return;
            }
            restored = true;
            if (folder === null) setCurrent(null, t`All characters`);
            else reapply(folderView(folder));
        } else if (currentId) {
            const savedView = await call('get', { id: currentId });
            if (!savedView) {
                toastr.warning(t`The view you were using could not be loaded. The list shows all characters until it can be.`);
                return;
            }
            restored = true;
            if (savedView.notFound) {
                reapplied = true;
                applyView(null);
            } else {
                reapply(savedView);
            }
        }
        restored = true;
        if (reapplied && draft && draft.id === currentId) deps.setView(fullView(draft.view));
        refreshSavedViewState();
    }

    /** @returns {{ id: string|null, view: object } | null} */
    function readDraft() {
        const draft = safeGet(DRAFT_KEY);
        return draft && typeof draft === 'object' && draft.view && typeof draft.view === 'object' ? { id: typeof draft.id === 'string' ? draft.id : null, view: draft.view } : null;
    }

    const onPageHide = () => refreshSavedViewState();
    window.addEventListener('pagehide', onPageHide);
    const picker = { changed };
    pickers.add(picker);
    drawPicker();

    return {
        ports,
        /** Draws the picker again and keeps the unsaved changes, after the list's view changed */
        refresh: refreshSavedViewState,
        apply,
        restore,
        changed,
        dispose() {
            window.removeEventListener('pagehide', onPageHide);
            pickers.delete(picker);
        },
    };
}

/** The saved views changed elsewhere: each list reads them again. */
export async function onSavedViewsChanged() {
    await Promise.all([...pickers].map(picker => picker.changed()));
}
