import {
    characterThumbnail,
    mayLeaveChat,
    removeCharacterFromUI,
    getPastCharacterChats,
} from '../script.js';
import { drawerCharacterList, getCharacters, removeCharacterListRow } from './character-list.js';
import { getRequestHeaders } from './request-headers.js';
import { charactersStore, this_avatar } from './character-store.js';
import { event_types, eventSource } from './events.js';

import { loader } from './action-loader.js';
import { convertCharactersToPersonas } from './personas.js';
import { bulkTagInputUi, compareTagsForSort, readTagsForIds, removeEntityTags, rereadResidentEntityTagIds, tagsStore } from './tags.js';
import { t } from './i18n.js';
import { escapeHtml } from './utils.js';
import { accountStorage } from './util/AccountStorage.js';
import { emptySelection, isSelected, setOne, setRange, setAll, isEverything, isEmpty, countSelection, selectionToWire } from './bulk-selection.js';

/**
 * @typedef {object} PreparedSelection
 * @property {object} selection
 * @property {number} count
 * @property {boolean} containsCurrent
 * @property {string[]} sample
 */

/**
 * @param {object} wire
 * @returns {Promise<PreparedSelection|null>}
 */
async function prepareSelection(wire) {
    const response = await fetch('/api/characters/bulk/prepare', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ selection: wire, current: this_avatar }),
    });
    if (!response.ok) {
        toastr.error(t`The selected characters could not be read.`, t`Bulk edit`);
        return null;
    }
    const prepared = { ...await response.json(), selection: wire };
    if (Array.isArray(prepared.missing) && prepared.missing.length > 0) {
        toastr.warning(t`These selected characters no longer exist, so they are left out:` + `<br />${prepared.missing.map(escapeHtml).join('<br />')}`,
            t`Bulk edit`, { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });
    }
    return prepared;
}

/**
 * @param {object} selection
 * @returns {AsyncGenerator<string[], void, undefined>}
 */
async function* preparedAvatars(selection) {
    /** @type {string|undefined} */
    let after;
    for (;;) {
        const response = await fetch('/api/characters/bulk/ids', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ selection, ...(after === undefined ? {} : { after }) }),
        });
        if (!response.ok) throw new Error(`/api/characters/bulk/ids failed with ${response.status}`);
        const page = await response.json();
        if (page.avatars.length > 0) yield page.avatars;
        if (!page.more || page.avatars.length === 0 || typeof page.after !== 'string') return;
        after = page.after;
    }
}

async function selectionSamples(prepared) {
    try {
        const { characterRepository } = await import('./character-repository.js');
        const found = await characterRepository.getMany(prepared.sample);
        return prepared.sample.map(avatar => found.get(avatar)).filter(Boolean).map(character => ({ name: character.name, image: characterThumbnail(character) }));
    } catch { return []; }
}

/**
 * The characters the page holds or shows in the list, whose changes the run answers with.
 * @param {CharacterListUi | null} ui
 * @returns {string[]}
 */
function watchedAvatars(ui) {
    const avatars = new Set(charactersStore.getAll().map(character => character.avatar));
    for (const row of ui?.view().rows ?? []) {
        if (row.type === 'character') avatars.add(row.entity);
    }
    return [...avatars];
}

/**
 * @param {string} title
 * @param {number} total
 */
function progressToast(title, total) {
    const message = (/** @type {number} */ done) => t`${done} of ${total} done…`;
    const toast = toastr.info(message(0), title, { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false });
    return {
        update: (/** @type {number} */ done) => toast?.find?.('.toast-message')?.text(message(done)),
        close: () => toastr.clear(toast),
    };
}

/**
 * @param {PreparedSelection} prepared
 * @param {string} action
 * @param {object} options
 * @param {string} title
 * @param {CharacterListUi | null} ui the list the selection was made in
 * @param {(line: { avatar: string, [key: string]: any }) => Promise<void>|void} [onItem]
 * @returns {Promise<{ done: number, failed: { avatar: string, error: string }[], stopped: boolean }>}
 */
async function runPrepared(prepared, action, options, title, ui, onItem) {
    const progress = progressToast(title, prepared.count);
    /** @type {{ avatar: string, error: string }[]} */
    const failed = [];
    let done = 0;
    let finished = false;
    try {
        const response = await fetch('/api/characters/bulk/run', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ selection: prepared.selection, action, options, watch: watchedAvatars(ui) }),
        });
        if (!response.ok || !response.body) {
            return { done, failed, stopped: true };
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffered = '';
        for (;;) {
            const { value, done: ended } = await reader.read();
            buffered += decoder.decode(value ?? new Uint8Array(), { stream: !ended });
            let newline;
            while ((newline = buffered.indexOf('\n')) !== -1) {
                const text = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                if (!text.trim()) continue;
                const line = JSON.parse(text);
                switch (line.type) {
                    case 'item':
                        await onItem?.(line);
                        break;
                    case 'failed':
                        failed.push({ avatar: line.avatar, error: line.error });
                        break;
                    case 'progress':
                        done = line.done;
                        progress.update(line.done + line.failed);
                        break;
                    case 'done':
                        done = line.done;
                        finished = true;
                        break;
                    case 'error':
                        done = line.done;
                        break;
                }
            }
            if (ended) break;
        }
    } catch (error) {
        console.error(`Bulk ${action} failed:`, error);
    } finally {
        progress.close();
    }
    return { done, failed, stopped: !finished };
}

/**
 * @param {string} title
 * @param {{ failed: { avatar: string }[], stopped: boolean }} result
 * @param {(avatar: string) => string} [nameOf]
 */
function reportBulkProblems(title, result, nameOf = avatar => avatar) {
    if (result.failed.length > 0) {
        toastr.error(t`These characters were not done:` + `<br />${result.failed.map(entry => escapeHtml(nameOf(entry.avatar))).join('<br />')}`,
            title, { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });
    }
    if (result.stopped) {
        toastr.error(t`It stopped before the end. The characters it hadn't reached yet were not done.`, title, { timeOut: 0, extendedTimeOut: 0 });
    }
}

async function clearDeletedCharacterStorage() {
    const prefixes = ['mediaWarningShown:'];
    /** @type {Map<string, string[]>} */
    const keysByAvatar = new Map();
    for (const key of Object.keys(accountStorage.getState())) {
        const prefix = prefixes.find(p => key.startsWith(p));
        if (!prefix) continue;
        const avatar = key.slice(prefix.length);
        keysByAvatar.set(avatar, [...(keysByAvatar.get(avatar) ?? []), key]);
    }
    const avatars = [...keysByAvatar.keys()];
    for (let start = 0; start < avatars.length; start += 500) {
        const chunk = avatars.slice(start, start + 500);
        const response = await fetch('/api/characters/exists', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ids: chunk }) });
        if (!response.ok) return;
        const exists = await response.json();
        for (const avatar of chunk) {
            if (exists[avatar] === false) keysByAvatar.get(avatar).forEach(key => accountStorage.removeItem(key));
        }
    }
}

/**
 * Static object representing the actions of the
 * character context menu override.
 */
function applyFavorite(avatar, fav) {
    const character = charactersStore.get(avatar);
    if (character) {
        character.fav = fav;
        if (character.data?.extensions) character.data.extensions.fav = fav;
    }
}

/** @typedef {ReturnType<import('./character-list.js').CharacterList['ui']>} CharacterListUi */

/**
 * Represents a tag control not bound to a single character
 */

class BulkTagPopupHandler {
    #surface = null;
    /** @type {() => CharacterListUi | null} */
    #ui;
    #samples = [];
    #version = 0;
    #operations = Promise.resolve();
    /**
     * The characters named for this popup: the ones passed to show(), or the first ones of the selection.
     * @type {string[]}
     */
    characterIds = [];

    /**
     * A storage of the current mutual tags, as calculated by getMutualTags()
     * @type {object[]}
     */
    currentMutualTags = [];

    /** @type {PreparedSelection|null} */
    #prepared = null;

    /** @type {string[]} */
    #mutualTagIds = [];

    /**
     * Characters can be passed in with the show() call.
     * @param {() => CharacterListUi | null} ui the list whose dialogs it draws
     */
    constructor(ui) {
        this.#ui = ui;
    }

    /**
     * Append and show the tag control for these characters.
     *
     * @param {string[]} characterIds - The characters that are shown inside the popup
     */
    async show(characterIds) {
        if (!Array.isArray(characterIds) || characterIds.length === 0) {
            console.log('No characters selected for bulk edit tags.');
            return;
        }
        const prepared = await prepareSelection({ include: characterIds.slice() });
        if (!prepared) return;
        await this.showPrepared(prepared, characterIds.slice());
    }

    /**
     * @param {PreparedSelection} prepared
     * @param {string[]} [characterIds]
     */
    async showPrepared(prepared, characterIds = prepared.sample) {
        this.#prepared = prepared;
        this.characterIds = characterIds;
        if (prepared.count === 0) {
            this.#prepared = null;
            return;
        }

        const version = ++this.#version;
        this.#samples = await selectionSamples(prepared);
        if (version !== this.#version || this.#prepared !== prepared) return;
        const ui = this.#ui();
        if (!ui) return;
        this.#surface = ui.bulkTags({ count: prepared.count, samples: this.#samples, tags: [] }, {
            input: bulkTagInputUi(tag => this.#prepared === prepared ? this.addTag(tag) : undefined, () => this.getMutualTagIds()),
            action: (action, id) => ({ reset: () => this.resetTags(), mutual: () => this.removeMutual(),
                importAll: () => this.importAllTags(), importExisting: () => this.importExistingTags(), remove: () => this.removeTag({ id }) }[action])(),
            close: () => this.hide(),
        });

        await this.refresh();
    }

    /**
     * Asks the server which tags every selected character carries, reads their definitions, and draws them.
     */
    async refresh() {
        if (!this.#prepared) return;
        const prepared = this.#prepared;
        const response = await fetch('/api/characters/bulk/mutual-tags', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ selection: this.#prepared.selection }),
        });
        if (!response.ok) {
            toastr.error(t`The server could not be asked which tags they have.`, t`Tags could not be read`);
            return;
        }
        const { tagIds } = await response.json();
        if (this.#prepared !== prepared) return;
        this.#mutualTagIds = tagIds;
        await readTagsForIds(tagIds);
        if (this.#prepared === prepared) this.#surface?.show({ count: prepared.count, samples: this.#samples,
            tags: this.getMutualTags().map(tag => ({ id: tag.id, name: tag.name, thing: tag.thing, removable: true, inactive: false, actionable: false, className: tag.class ?? '', title: tag.title ?? '', icon: tag.icon ?? '' })) });
    }

    /**
     * @param {string} action
     * @param {object} [options]
     */
    async #run(action, options = {}) {
        const prepared = this.#prepared;
        if (!prepared) return;
        const run = async () => {
            if (this.#prepared !== prepared) return;
            const editedAvatars = [];
            const result = await runPrepared(prepared, action, options, t`Bulk tag edit`, this.#ui(), line => void editedAvatars.push(line.avatar));
            if (editedAvatars.length) await rereadResidentEntityTagIds(editedAvatars);
            reportBulkProblems(t`Bulk tag edit`, result);
            if (this.#prepared === prepared) await this.refresh();
        };
        this.#operations = this.#operations.then(run, run);
        await this.#operations;
    }

    async importExistingTags() {
        await this.#run('tag-import', { onlyExisting: true });
    }

    /**
     * Import all tags for all selected characters
     */
    async importAllTags() {
        await this.#run('tag-import', { onlyExisting: false });
    }

    /**
     * @returns {string[]}
     */
    getMutualTagIds() {
        return this.#mutualTagIds.slice();
    }

    /**
     * Builds a list of all tags that the provided characters have in common.
     *
     * @returns {Array<object>} A list of mutual tags
     */
    getMutualTags() {
        this.currentMutualTags = this.#mutualTagIds.map(id => tagsStore.get(id)).filter(Boolean).sort(compareTagsForSort);
        return this.currentMutualTags;
    }

    /** @param {import('./tags.js').Tag} tag */
    async addTag(tag) {
        await this.#run('tag-add', { tagIds: [tag.id] });
    }

    /** @param {{ id: string }} tag */
    async removeTag(tag) {
        await this.#run('tag-remove', { tagIds: [tag.id] });
    }

    /**
     * Hide and remove the tag control
     */
    hide() {
        this.#version++;
        this.#surface?.close();
        this.#surface = null;
        this.#samples = [];
        this.#prepared = null;
        this.#mutualTagIds = [];

        // No need to redraw here, all tags actions were redrawn when they happened
    }

    /**
     * Empty the tag map for the given characters
     */
    async resetTags() {
        await this.#run('tag-reset');
    }

    /**
     * Remove the mutual tags for all given characters
     */
    async removeMutual() {
        await this.#run('tag-remove', { tagIds: this.getMutualTagIds() });
    }
}

class BulkEditOverlayState {
    /**
     *
     * @type {number}
     */
    static browse = 0;

    /**
     *
     * @type {number}
     */
    static select = 1;
}

/** @type {BulkEditOverlay | null} the drawer's list's, which `new BulkEditOverlay()` answers */
let drawerOverlay = null;

/**
 * A character list's bulk selection: whether it is selecting, what is selected, and the actions run on it. The
 * selection is kept in the list's view settings (`selection`).
 */
class BulkEditOverlay {
    #state = BulkEditOverlayState.browse;
    #selection = emptySelection();
    #selectionQueryKey = '';
    /** @type {() => import('./character-list.js').CharacterList} */
    #list;
    #bulkTagPopupHandler = new BulkTagPopupHandler(() => this.#list().ui());
    lastSelected = { position: undefined, select: undefined };

    /**
     * @param {import('./character-list.js').CharacterList} [list] the list it selects in; without one, the drawer's,
     *   whose selection there is one of
     */
    constructor(list) {
        if (!list && drawerOverlay) return drawerOverlay;
        this.#list = list ? () => list : drawerCharacterList;
        if (!list) drawerOverlay = this;
    }

    /**
     * @param {import('./character-list.js').CharacterList} list
     * @returns {BulkEditOverlay} another list's selection
     */
    forList(list) {
        return new BulkEditOverlay(list);
    }

    get state() { return this.#state; }
    set state(value) {
        if (value === this.#state) return;
        this.#state = value;
        if (value === BulkEditOverlayState.browse) this.clearSelectedCharacters();
        else this.#selectionQueryKey = this.#list().pageContext().queryKey;
        this.publish();
    }
    get bulkTagPopupHandler() { return this.#bulkTagPopupHandler; }
    get selectedCharacters() {
        const avatars = new Set(this.#selection.include.keys());
        for (const row of this.#list().ui()?.view().rows ?? []) {
            if (row.type === 'character' && isSelected(this.#selection, row.entity, row.position)) avatars.add(row.entity);
        }
        return [...avatars];
    }
    browseState = () => { this.state = BulkEditOverlayState.browse; };
    selectState = () => { this.state = BulkEditOverlayState.select; };
    publish = (countOverride) => {
        this.#keep();
        const ui = this.#list().ui();
        if (!ui) return;
        const { count, approx } = countOverride === undefined ? countSelection(this.#selection, this.#list().pageContext().total) : { count: countOverride, approx: false };
        ui.actions.show({ selecting: this.state === BulkEditOverlayState.select,
            selected: this.selectedCharacters, count, approximate: approx, all: isEverything(this.#selection) });
    };
    /** Keeps the selection in the list's view settings; browsing with nothing selected keeps none. */
    #keep() {
        const selecting = this.#state === BulkEditOverlayState.select;
        const { all, ranges, excludeRanges, include, exclude } = this.#selection;
        this.#list().view.set('selection', selecting || !isEmpty(this.#selection) ? {
            selecting, queryKey: this.#selectionQueryKey, all, ranges, excludeRanges, include: [...include], exclude: [...exclude],
        } : undefined);
    }
    /** Takes up the selection the list's view settings keep, before its first page is drawn. */
    restore() {
        const kept = /** @type {any} */ (this.#list().view.get('selection'));
        if (!kept || typeof kept !== 'object') return;
        const pairs = (/** @type {unknown} */ list) => new Map(Array.isArray(list) ? list.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string') : []);
        const ranges = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter(range => Array.isArray(range) && range.length === 2 && range.every(Number.isInteger)) : []);
        this.#selection = { all: kept.all === true, ranges: ranges(kept.ranges), excludeRanges: ranges(kept.excludeRanges), include: pairs(kept.include), exclude: pairs(kept.exclude) };
        this.#selectionQueryKey = typeof kept.queryKey === 'string' ? kept.queryKey : '';
        this.#state = kept.selecting === true ? BulkEditOverlayState.select : BulkEditOverlayState.browse;
    }
    onPageLoad = () => {
        const key = this.#list().pageContext().queryKey;
        if (this.state === BulkEditOverlayState.select && this.#selectionQueryKey !== key) {
            this.clearSelectedCharacters();
            this.#selectionQueryKey = key;
        }
        this.publish();
    };
    toggleCharacter = (id, position, shift = false) => {
        const select = !isSelected(this.#selection, id, position);
        if (shift && this.lastSelected.select !== undefined) {
            if (select !== this.lastSelected.select) return;
            if (Number.isInteger(position) && Number.isInteger(this.lastSelected.position)) setRange(this.#selection, this.lastSelected.position, position, select);
            else setOne(this.#selection, id, position, select);
        } else setOne(this.#selection, id, position, select);
        this.lastSelected = { position, select };
        this.publish();
    };
    toggleSingleCharacter = (id, position = -1) => this.toggleCharacter(id, position);
    toggleSelectAll = () => {
        setAll(this.#selection, !isEverything(this.#selection));
        this.lastSelected = { position: undefined, select: undefined };
        this.publish();
    };
    clearSelectedCharacters = () => {
        setAll(this.#selection, false);
        this.lastSelected = { position: undefined, select: undefined };
        this.publish();
    };

    /**
     * Has the server read the selection (how many it holds, which are gone) and hands it to `use`.
     * @param {(prepared: PreparedSelection) => Promise<void>} use
     */
    #withPrepared = async (use) => {
        if (isEmpty(this.#selection)) {
            toastr.info(t`No characters are selected.`, t`Bulk edit`);
            return;
        }
        const reading = loader.show({ slug: 'bulk-prepare', title: t`Bulk edit`, message: t`Reading the selection…`, toastMode: loader.ToastMode.STATIC });
        let prepared;
        try {
            prepared = await prepareSelection(selectionToWire(this.#selection, this.#list().pageContext().query));
        } finally {
            await reading.hide();
        }
        if (!prepared) return;
        if (prepared.count === 0) {
            toastr.info(t`None of the selected characters exist any more.`, t`Bulk edit`);
            return;
        }
        await use(prepared);
    };

    /**
     * Toggles the favorite status of every selected character, on the server.
     *
     * @returns {Promise<void>}
     */
    handleContextMenuFavorite = async () => {
        await this.#withPrepared(async (prepared) => {
            const result = await runPrepared(prepared, 'fav', {}, t`Favorite`, this.#list().ui(), line => applyFavorite(line.avatar, line.fav));
            reportBulkProblems(t`Favorite`, result);
        });
        await getCharacters({ keepListPosition: true });
        this.browseState();
    };

    /**
     * Duplicates every selected character, on the server.
     *
     * @returns {Promise<void>}
     */
    handleContextMenuDuplicate = async () => {
        await this.#withPrepared(async (prepared) => {
            const result = await runPrepared(prepared, 'duplicate', {}, t`Duplicate`, this.#list().ui());
            reportBulkProblems(t`Duplicate`, result);
        });
        await getCharacters({ keepListPosition: true });
        this.browseState();
    };

    /**
     * Converts every selected character to a persona. It asks only about a character whose persona already exists,
     * or whose description uses macros, when that character comes up.
     *
     * @returns {Promise<void>}
     */
    handleContextMenuPersona = async () => {
        await this.#withPrepared(async (prepared) => {
            const progress = progressToast(t`Convert to persona`, prepared.count);
            let result;
            try {
                result = await convertCharactersToPersonas(preparedAvatars(prepared.selection), done => progress.update(done));
            } catch (error) {
                console.error('Bulk persona conversion failed:', error);
                toastr.error(t`It stopped before the end. The characters it hadn't reached yet were not converted.`, t`Convert to persona`);
                return;
            } finally {
                progress.close();
            }
            if (result.converted > 0) {
                toastr.success(t`${result.converted} persona(s) created. You can pick them on the Personas page.`, t`Convert to persona`);
            }
            if (result.failed.length > 0) {
                toastr.error(t`These characters were not converted:` + `<br />${result.failed.map(escapeHtml).join('<br />')}`, t`Convert to persona`, { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });
            }
            if (result.cancelled) {
                toastr.info(t`Cancelled. The characters after that one were not converted.`, t`Convert to persona`);
            }
        });

        this.browseState();
    };

    /**
     * Asks, showing exactly how many characters will go, then deletes every selected character on the server.
     *
     * @returns {Promise<void>}
     */
    handleContextMenuDelete = async () => {
        await this.#withPrepared(async (prepared) => {
            const ui = this.#list().ui();
            if (!ui) return;
            const deleteChats = await ui.confirmDelete(prepared.count, await selectionSamples(prepared));
            if (deleteChats === null) return;

            if (prepared.containsCurrent && !mayLeaveChat()) return;

            const cachedByAvatar = new Map(charactersStore.getAll().map(character => [character.avatar, character]));
            /** @type {Map<string, any[]>} */
            const pastChats = new Map();
            if (deleteChats) {
                for (const avatar of cachedByAvatar.keys()) {
                    pastChats.set(avatar, await getPastCharacterChats(avatar));
                }
            }

            /** @type {{avatar: string, entity: object}[]} */
            const removedCached = [];
            /** @type {string[]} */
            const removedRows = [];
            const result = await runPrepared(prepared, 'delete', { deleteChats }, t`Bulk Delete`, ui, async (line) => {
                removedRows.push(line.avatar);
                const character = cachedByAvatar.get(line.avatar);
                if (!character) return;
                accountStorage.removeItem(`mediaWarningShown:${character.avatar}`);
                removeEntityTags(character.avatar);
                for (const chat of pastChats.get(character.avatar) ?? []) {
                    await eventSource.emit(event_types.CHAT_DELETED, chat.file_name.replace('.jsonl', ''));
                }
                await eventSource.emit(event_types.CHARACTER_DELETED, { character });
                removedCached.push({ avatar: character.avatar, entity: character });
            });

            if (prepared.containsCurrent) {
                await removeCharacterFromUI(removedCached);
            } else {
                for (const { avatar, entity } of removedCached) charactersStore.reportRemoved(avatar, entity);
                await getCharacters({ keepListPosition: true });
            }
            for (const avatar of removedRows) removeCharacterListRow(avatar);

            reportBulkProblems(t`Bulk Delete`, result);
            clearDeletedCharacterStorage().catch(error => console.warn('Could not forget deleted characters in the browser:', error));
        });

        this.browseState();
    };

    /**
     * Hands the selected characters to `run`, a page of them at a time, then stops selecting.
     * @param {(avatars: string[]) => Promise<void>} run
     */
    runOnSelected = async (run) => {
        await this.#withPrepared(async (prepared) => {
            for await (const avatars of preparedAvatars(prepared.selection)) await run(avatars);
        });
        this.browseState();
    };

    /**
     * Attaches and opens the tag menu for every selected character.
     */
    handleContextMenuTag = async () => {
        await this.#withPrepared(async (prepared) => {
            await this.#bulkTagPopupHandler.showPrepared(prepared);
        });
        this.browseState();
    };
}

export { BulkEditOverlay };
