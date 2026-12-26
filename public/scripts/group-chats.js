import { openInChatTab } from './chat-tab.js';
import { displayedThumbnail } from './displayed-thumbnail.js';

import { groupsStore, readGroups, retainCachedGroups, releaseUnshownGroupsSoon } from './group-store.js';
import { onAnyEntityStoreChange } from './entity-store.js';

import {
    isDataURL,
} from './utils.js';
import { invalidateGroupsFuseIndex } from './power-user.js';
import { characterRepository } from './character-repository.js';
import { checkCharactersExistOrNull } from './character-existence-check.js';

import {
    printMessages,
    default_avatar,
    clearChat,
    setCharacterName,
    setEditedMessageId,
    is_send_press,
    updateChatMetadata,
    characterThumbnail,
    cancelTtsPlay,
    displayPastChats,
    ensureMessageMediaIsArray,
    requestChatOpen,
    takeOpenedChat,
    chatOpenAsk,
    chatOpenRejected,
    _snapshotMessages,
    removeMessageElements,
} from '../script.js';
import { chat } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { charactersStore, cacheCharacter, setCharacterId, setOpenGroupId } from './character-store.js';
import { eventSource, event_types } from './events.js';
import { _setChatIntegrity, takeFirstMessage, takeSiblingPlace } from './chat-store.js';
import { forgetNearSiblings } from './near-siblings.js';
import { t } from './i18n.js';

export {
    selected_group,
    getGroupAvatar,
    resetSelectedGroup,
};

export { groupsStore };

/** @type {string|null} */
let selected_group = null;

export const group_activation_strategy = {
    NATURAL: 0,
    LIST: 1,
    MANUAL: 2,
    POOLED: 3,
};

export const group_generation_mode = {
    SWAP: 0,
    APPEND: 1,
    APPEND_DISABLED: 2,
};

export const DEFAULT_AUTO_MODE_DELAY = 5;


groupsStore.onChange(() => invalidateGroupsFuseIndex());
groupsStore.onChange(change => {
});
retainCachedGroups(() => [selected_group]);

/**
 * @param {Set<string>} upserted
 * @param {Set<string>} deleted
 * @returns {Promise<void>}
 */
export async function applyCachedGroupChanges(upserted, deleted) {
    const changed = [...upserted].filter(id => groupsStore.has(id));
    const gone = [...deleted].filter(id => groupsStore.has(id));
    const fresh = changed.length > 0 ? await readGroups(changed) : new Map();
    for (const id of changed) {
        const group = fresh.get(id);
        const cachedGroup = groupsStore.get(id);
        if (!cachedGroup) continue;
        if (!group) {
            gone.push(id);
            continue;
        }
        for (const field of Object.keys(cachedGroup)) {
            if (!(field in group)) delete cachedGroup[field];
        }
        const patch = Object.fromEntries(Object.entries(group).filter(([field, value]) => JSON.stringify(cachedGroup[field]) !== JSON.stringify(value)));
        if (Object.keys(patch).length > 0) groupsStore.update(id, patch);
    }
    for (const id of gone) groupsStore.remove(id);
}


/**
 * Looks up a group member in the client character cache by avatar. A miss means
 * "not cached", not "does not exist" - see `characterRepository.exists()` for that.
 * @param {string} member Group member entry (usually an avatar, occasionally a legacy name)
 * @returns {Character|undefined}
 */
function findGroupMemberCharacter(member) {
    return charactersStore.get(member);
}

/**
 * @param {string[]} members
 * @returns {Promise<{resolved: Character[], unresolved: string[]}>}
 */
async function resolveGroupMembers(members) {
    /** @type {Map<string, Character>} */
    const local = new Map();
    /** @type {string[]} */
    const toFetch = [];
    for (const member of members) {
        const character = findGroupMemberCharacter(member);
        if (character) local.set(member, character);
        else toFetch.push(member);
    }

    const fetched = toFetch.length > 0 ? await characterRepository.getMany(toFetch) : new Map();

    /** @type {Character[]} */
    const resolved = [];
    /** @type {string[]} */
    const unresolved = [];
    for (const member of members) {
        const character = local.get(member) ?? fetched.get(member);
        if (character) resolved.push(character);
        else unresolved.push(member);
    }

    return { resolved, unresolved };
}

let requestedOpenGroupMembers = new Set();
/** @type {string|null} */
let requestedForGroupId = null;

/**
 * @returns {Promise<void>}
 */
export function cacheOpenGroupMembers() {
    openGroupMembersLoading = openGroupMembersLoading.then(cacheMissingOpenGroupMembers);
    return openGroupMembersLoading;
}

let openGroupMembersLoading = Promise.resolve();

async function cacheMissingOpenGroupMembers() {
    const groupId = selected_group;
    if (!groupId) return;
    if (requestedForGroupId !== groupId) {
        requestedForGroupId = groupId;
        requestedOpenGroupMembers = new Set();
    }
    const members = groupsStore.get(groupId)?.members;
    if (!Array.isArray(members)) return;
    const missing = members.filter(member => typeof member === 'string' && !charactersStore.has(member) && !requestedOpenGroupMembers.has(member));
    if (missing.length === 0) return;
    for (const member of missing) requestedOpenGroupMembers.add(member);
    try {
        const { resolved } = await resolveGroupMembers(missing);
        const full = await characterRepository.fullMany(resolved.map(character => character.avatar));
        if (selected_group !== groupId) return;
        for (const character of full.values()) if (!character.damaged) cacheCharacter(character);
    } catch (error) {
        console.error('Could not read the open group\'s members:', error);
        for (const member of missing) requestedOpenGroupMembers.delete(member);
    }
}

onAnyEntityStoreChange(store => {
    queueMicrotask(() => {
        if (store === groupsStore) void cacheOpenGroupMembers();
    });
});

/**
 * Validates a group by checking if all members exist and removing duplicates.
 * A `findGroupMemberCharacter` miss only means "not cached", so missing members are decided by
 * `checkCharactersExistOrNull`. A failed or partial answer marks no member missing.
 * @param {Group} group Group to validate
 * @returns {Promise<void>}
 */
export async function validateGroup(group) {
    if (!group) return;

    const membersArray = Array.isArray(group.members) ? group.members : [];
    const needsExistenceCheck = membersArray.filter(member => !findGroupMemberCharacter(member));

    /** @type {Record<string, boolean>|null} */
    let existsResult = await checkCharactersExistOrNull(needsExistenceCheck);

    if (existsResult !== null && needsExistenceCheck.some(member => !(member in existsResult))) {
        console.warn('validateGroup: partial existence check, skipping missing-member detection', group.id);
        existsResult = null;
    }

    const missing = existsResult === null
        ? []
        : membersArray.filter(member => !findGroupMemberCharacter(member) && !existsResult[member]);
    if (missing.length) {
        toastr.warning(t`These members of the group can't be found as characters: ${missing.join(', ')}. They stay in the group; remove them from its member list if they are gone.`,
            t`Group Validation`, { preventDuplicates: true, escapeHtml: true });
    }
}

/**
 * Opens the group's chat at this tab's position in the tree. `goTo` moves to that message first; null means the
 * tree root.
 * @param {string} groupId
 * @param {{ goTo?: string|null, reload?: boolean, opened?: import('../script.js').OpenedChat|null }} [options]
 * @returns {Promise<void>}
 */
export async function openGroupConversation(groupId, { goTo, reload = false, opened = null } = {}) {
    const group = groupsStore.get(groupId);
    if (!group) {
        console.warn('Group not found', groupId);
        return;
    }

    await validateGroup(group);
    if (groupId === selected_group) await cacheOpenGroupMembers();

    /** @type {import('../script.js').OpenedChat} */
    let openedChat;
    try {
        openedChat = opened ?? await requestChatOpen({ group_id: groupId, ...(goTo === undefined ? {} : { go_to: goTo }) });
    } catch (error) {
        console.error('Could not open the group chat:', error);
        toastr.error(t`The chat could not be opened. Check the server connection and try again.`, t`Chat not opened`);
        return;
    }
    groupsStore.update(group.id, { date_last_chat: openedChat.date_last_chat ?? group.date_last_chat });

    const data = Array.isArray(openedChat.messages) ? openedChat.messages : [];
    const metadata = openedChat.chat_metadata ?? {};

    forgetNearSiblings({ group_id: groupId });
    chat.splice(0, chat.length, ...data.map(takeSiblingPlace));
    chat.forEach(ensureMessageMediaIsArray);
    removeMessageElements();
    await takeFirstMessage({ group_id: groupId }, openedChat, { render: false });
    await printMessages();
    if (!data.length && chat.length === 1) {
        await eventSource.emit(event_types.MESSAGE_RECEIVED, 0, 'first_message');
        await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, 0, 'first_message');
    }
    _snapshotMessages();

    updateChatMetadata(metadata, true);

    if (reload) emitGroupSelected(groupId);

    await eventSource.emit(event_types.CHAT_CHANGED);
}

/**
 * @param {string} [groupId=selected_group]
 * @returns {Promise<{resolved: Character[], unresolved: string[]}>}
 */
export async function getGroupMembers(groupId = selected_group) {
    const group = groupsStore.get(groupId);
    if (!group) return { resolved: [], unresolved: [] };
    return resolveGroupMembers(group.members);
}

/**
 * Retrieves the member names of a group. If the group is not selected, an empty array is returned.
 * @returns {string[]} An array of character names representing the members of the group.
 */
export function getGroupNames() {
    if (!selected_group) {
        return [];
    }
    const groupMembers = groupsStore.get(selected_group)?.members;
    return Array.isArray(groupMembers)
        ? groupMembers.map(x => charactersStore.get(x)?.name).filter(x => x)
        : [];
}

function resetSelectedGroup() {
    selected_group = null;
    setOpenGroupId(null);
    releaseUnshownGroupsSoon();
}


/**
 * Checks if a URL is a valid image URL.
 * @param {string} url URL to check
 * @returns {boolean} True if valid, false otherwise
 */
function isValidImageUrl(url) {
    // check if empty dict
    if (!url || Object.keys(url).length === 0) {
        return false;
    }
    return isDataURL(url) || (url && (url.startsWith('user') || url.startsWith('/user')));
}

/**
 * Gets a group avatar's image sources without rendering DOM.
 * @param {Group} group Group object
 * @returns {{ images: string[], custom: boolean }}
 */
export function getGroupAvatarView(group) {
    if (!group) return { images: [default_avatar], custom: true };
    if (isValidImageUrl(group.avatar_url)) return { images: [displayedThumbnail(group.avatar_thumbnail, group.avatar_thumbnail_still) ?? group.avatar_url], custom: true };
    const images = [];
    for (const member of group.members ?? []) {
        const avatar = charactersStore.get(member)?.avatar ?? (/\.(png|webp|jpe?g|gif)$/i.test(member) ? member : undefined);
        if (avatar && avatar !== 'none') {
            const own = group.member_thumbnails?.[member];
            images.push(own ? displayedThumbnail(own, group.member_thumbnails_still?.[member]) : characterThumbnail(charactersStore.get(member) ?? avatar));
        }
        if (images.length === 4) break;
    }
    return { images, custom: false };
}

function getGroupAvatar(group) {
    const view = getGroupAvatarView(group);
    if (!view.images.length) return $('<div class="missing-avatar fa-solid fa-user-slash"></div>');
    const element = $('<div></div>').addClass(view.custom ? 'avatar' : `avatar avatar_collage collage_${view.images.length}`).attr('title', group?.name ?? '');
    view.images.forEach((image, index) => element.append($('<img loading="lazy">').attr('src', image).addClass(`img_${index + 1}`)));
    return element;
}

/** @returns {boolean} whether more than one character is present in the open chat */
export function severalPresent() {
    return (groupsStore.get(selected_group)?.members?.length ?? 1) > 1;
}

/** Readies the page for replies, where a group is open: whose they are, the server says. */
export async function beginGroupReplies() {
    if (!selected_group) return;
    await cacheOpenGroupMembers();
}

/**
 * Where a group is open, makes `speaker` the character whose reply is drawn next.
 * @param {{ avatar: string, name: string }} speaker
 */
export async function showSpeaker({ avatar, name }) {
    if (!selected_group) return;
    if (!charactersStore.has(avatar)) {
        const character = (await characterRepository.fullMany([avatar])).get(avatar);
        if (character && !character.damaged) cacheCharacter(character);
    }
    setCharacterId(avatar);
    setCharacterName(name);
}

export function endGroupReplies() {
    if (!selected_group) return;
    setCharacterId(undefined);
    setCharacterName('');
}


/** @param {string} id */
function emitGroupSelected(id) {
    eventSource.emit('groupSelected', { detail: { id, group: groupsStore.get(id) } });
}

/**
 * Opens a group chat by its ID and updates the UI accordingly.
 * @param {string} groupId ID of the group to open
 * @param {{ inTab?: boolean, preview?: boolean }} [options] `inTab`: skip `openInChatTab` because the tab is already
 *   in place (redraw, or tab just opened). `preview`: passed to `openInChatTab`.
 * @returns {Promise<boolean>} Whether the group was opened
 */
export async function openGroupById(groupId, { inTab = false, preview = undefined } = {}) {
    if (is_send_press) {
        return false;
    }

    if (!inTab && !await openInChatTab({ group: groupId }, preview === undefined ? {} : { preview })) {
        return false;
    }

    /** @type {import('../script.js').OpenedChat|null} */
    let opened = null;
    if (!groupsStore.has(groupId)) {
        try {
            opened = await requestChatOpen({ group_id: groupId, with_group: true });
        } catch (error) {
            if (error?.status === 404) {
                console.log('Group not found', groupId);
                return false;
            }
            console.error('Could not open the group:', groupId, error);
            toastr.error(t`The chat could not be opened. Check the server connection and try again.`, t`Chat not opened`);
            return false;
        }
        if (!groupsStore.has(groupId)) {
            console.log('Group not found', groupId);
            return false;
        }
    }

    releaseUnshownGroupsSoon();
    emitGroupSelected(groupId);

    if (selected_group === groupId) {
        return false;
    }

    setCharacterId(undefined);
    setCharacterName('');
    resetSelectedGroup();
    await clearChat({ clearData: true });
    cancelTtsPlay();
    selected_group = groupId;
    setOpenGroupId(groupId);
    setEditedMessageId(undefined);
    updateChatMetadata({}, true);
    await cacheOpenGroupMembers();
    await openGroupConversation(groupId, { opened });
    return true;
}


/**
 * Starts a new chat from the tree root via `/api/chats/new`. `deleteLine` is a leaf message id: the server first
 * deletes the messages only that branch holds.
 * @param {string} groupId Group ID
 * @param {{ deleteLine?: string|null }} [options]
 * @returns {Promise<void>}
 */
export async function createNewGroupChat(groupId, { deleteLine = null } = {}) {
    const group = groupsStore.get(groupId);

    if (!group) {
        return;
    }

    await clearChat({ clearData: true });

    const response = await fetch('/api/chats/new', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ group_id: group.id, ...(deleteLine ? { delete_line: deleteLine } : {}), ...chatOpenAsk({ group_id: group.id }) }),
    });
    if (!response.ok) {
        chatOpenRejected({ group_id: group.id });
        toastr.error(t`The new chat was not created. Check the server console for details.`, t`Group chat could not be created`);
        console.error('Group chat could not be created', response);
        return;
    }
    const { opened } = await response.json();
    updateChatMetadata({}, true);
    _setChatIntegrity(null);

    await openGroupConversation(group.id, { opened: opened ? takeOpenedChat({ group_id: group.id }, opened) : null });
    if (deleteLine) await eventSource.emit(event_types.CHAT_DELETED, deleteLine);
}

/**
 * Renders a group chat from an already-received open response.
 * @param {string} groupId
 * @param {import('../script.js').OpenedChat} opened Result of `takeOpenedChat()`.
 * @returns {Promise<void>}
 */
export async function showOpenedGroupChat(groupId, opened) {
    if (!groupsStore.get(groupId)) return;
    await clearChat({ clearData: true });
    updateChatMetadata({}, true);
    await openGroupConversation(groupId, { opened });
}

/**
 * Imports a group chat from a file and adds it to the group.
 * @param {FormData} formData Form data to send to the server
 * @param {object} [options={}] Options for the import
 * @param {boolean} [options.refresh] Whether to refresh the group chat list after import
 * @returns {Promise<string[]>} Leaf node ids of the imported chats.
 */
export async function importGroupChat(formData, { refresh = true } = {}) {
    formData.append('group_id', selected_group);

    const fetchResult = await fetch('/api/chats/group/import', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
        body: formData,
        cache: 'no-cache',
    });

    if (fetchResult.ok) {
        const data = await fetchResult.json();
        if (data.res) {
            const imported = typeof data.node_id === 'string' ? [data.node_id] : [];
            if (refresh) {
                await displayPastChats(imported);
            }

            return imported;
        }

        return [];
    }

    return [];
}


jQuery(() => {
    $(document).on('click', '.group_select:not([data-search-result-id])', async function () {
        const groupId = $(this).attr('data-grid');
        await openGroupById(groupId);
    });
});
