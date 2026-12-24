import { newUi, newUiStarted } from './new-ui-page.js';
import { openInChatTab } from './chat-tab.js';
import { textBox } from './text-box-editor.js';
import { takeTextCounts } from './text-counts.js';
import { displayedThumbnail } from './displayed-thumbnail.js';
import { blockWhileFieldEditing } from './character-field-editor.js';

import { groupsStore, cacheGroup, readGroups, retainCachedGroups, releaseUnshownGroupsSoon } from './group-store.js';
import { onAnyEntityStoreChange } from './entity-store.js';

import {
    delay,
    isDataURL,
    saveUserImage,
    getBase64Async,
} from './utils.js';
import { normalizeFav } from './hash-utils.js';
import { dragElement } from './RossAscends-mods.js';
import { externalMediaForbidden, invalidateGroupsFuseIndex } from './power-user.js';
import { debounce_timeout } from './constants.js';
import { characterRepository } from './character-repository.js';
import { checkCharactersExistOrNull } from './character-existence-check.js';

import {
    printMessages,
    default_avatar,
    clearChat,
    Generate,
    select_rm_info,
    setCharacterName,
    setEditedMessageId,
    is_send_press,
    resetChatState,
    selectRightMenuWithAnimation,
    updateChatMetadata,
    characterThumbnail,
    setMenuType,
    menu_type,
    cancelTtsPlay,
    displayPastChats,
    setCharacterSettingsOverrides,
    animation_duration,
    ensureMessageMediaIsArray,
    requestChatOpen,
    takeOpenedChat,
    chatOpenAsk,
    chatOpenRejected,
    _snapshotMessages,
    removeMessageElements,
} from '../script.js';
import { createCharacterList, getCharacters, printCharactersDebounced } from './character-list.js';
import { chat, chat_metadata } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { charactersStore, cacheCharacter, setCharacterId, setOpenGroupId } from './character-store.js';
import { eventSource, event_types } from './events.js';
import {
    groupEditorTagsUi, selectGroupTags, groupDraftTagIds, saveGroupDraftTags,
    removeEntityTags,
} from './tags.js';
import { _setChatIntegrity, takeFirstMessage, takeSiblingPlace } from './chat-store.js';
import { forgetNearSiblings } from './near-siblings.js';
import { groupMediaPreference, setGroupMediaPreference } from './chats.js';
import { setChatWorld, openWorld } from './world-links.js';
import { t } from './i18n.js';
import { adjustCrop } from './popup.js';
import { setViewState, viewHandle, viewState } from './view-state.js';
import { drawName } from './names.js';
import { CANDIDATE_NAME_STYLES } from './name-scopes.js';

export {
    selected_group,
    getGroupAvatar,
    resetSelectedGroup,
    select_group_chats,
};

export { groupsStore };

/** @type {string|null} */
let selected_group = null;
let openGroupId = null;
let newGroupMembers = [];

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

/**
 * Saves a single group property without re-uploading the whole group object.
 * @param {string} id Group ID
 * @param {object} props Properties to merge into the stored group
 * @returns {Promise<void>}
 */
async function saveGroupProperty(id, props) {
    const response = await fetch('/api/groups/save-partial', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ id, props }),
    });
    if (!response.ok) {
        toastr.error(t`The change was not saved. Check the server console for details.`, t`Group could not be saved`);
        console.error('Group property could not be saved', response);
        return;
    }
    takeTextCounts((await response.json().catch(() => ({}))).text_counts);
}

groupsStore.onChange(() => invalidateGroupsFuseIndex());
groupsStore.onChange(change => {
    if (change.op === 'removed') {
        missingGroupMembers.delete(change.id);
    }
    if (change.id === openGroupId) publishGroupEditor();
    if (change.op === 'updated' && change.id === openGroupId && change.patch) {
        if ('members' in change.patch) void printGroupLists();
        else if ('disabled_members' in change.patch) groupLists.members?.redraw();
    }
});
retainCachedGroups(() => [selected_group, openGroupId]);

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
 * @param {string} id
 * @param {object} props
 * @param {boolean} reload
 */
async function _saveProperty(id, props, reload = true) {
    await saveGroupProperty(id, props);
    if (reload) {
        await getCharacters();
    }
}

/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const _groupFieldSaveTimers = new Map();

/**
 * @param {string} id
 * @param {object} props
 * @param {boolean} reload
 */
function savePropertyDebounced(id, props, reload) {
    const key = `${id}:${Object.keys(props).sort().join(',')}`;
    clearTimeout(_groupFieldSaveTimers.get(key));
    _groupFieldSaveTimers.set(key, setTimeout(() => {
        _groupFieldSaveTimers.delete(key);
        _saveProperty(id, props, reload);
    }, debounce_timeout.relaxed));
}

/**
 * @param {string} id
 * @param {object} props
 * @param {boolean} immediately
 * @param {boolean} [reload=true]
 * @returns {Promise<void>}
 */
async function saveGroupField(id, props, immediately, reload = true) {
    if (!id) {
        return;
    }

    if (immediately) {
        return await _saveProperty(id, props, reload);
    }

    savePropertyDebounced(id, props, reload);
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
    missingGroupMembers.set(group.id, new Set(missing));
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

    if (reload) {
        select_group_chats(groupId, true);
    }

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
 * Updates the avatar display for a given group.
 * @param {Group} group Group object
 */
function updateGroupAvatar(group) {
    publishGroupEditor();

    $('.group_select:not([data-search-result-id])').each(function () {
        if ($(this).data('id') == group.id) {
            $(this).find('.avatar').replaceWith(getGroupAvatar(group));
        }
    });

    printCharactersDebounced();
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
    if (menu_type !== 'group_edit') {
        select_group_chats(selected_group, false);
        await delay(1);
    }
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

/** Avatars of who speaks and who speaks next, in order. @type {string[]} */
let speaking = [];
let automaticReplies = false;

/**
 * @param {string[]} avatars
 * @param {boolean} automatic whether replies go on by themselves
 */
export function showSpeaking(avatars, automatic) {
    if (avatars.join('\n') !== speaking.join('\n')) {
        speaking = avatars;
        groupLists.members?.redraw();
    }
    if (automatic !== automaticReplies) {
        automaticReplies = automatic;
        publishGroupEditor();
    }
}

/**
 * Deletes a group from the server by ID.
 * @param {string} id Group ID to delete
 * @returns {Promise<void>} Promise that resolves when the group is deleted
 */
async function deleteGroup(id) {
    const response = await fetch('/api/groups/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ id: id }),
    });

    if (response.ok) {
        await clearChat();
        selected_group = null;
        setOpenGroupId(null);
        removeEntityTags(id);
        resetChatState();
        await printMessages();
        groupsStore.remove(id);
        await getCharacters();

        select_rm_info('group_delete', id);

        $('#rm_button_selected_ch').children('h2').text('');
    }
}

/** @type {Map<string, Set<string>>} */
const missingGroupMembers = new Map();

function editorSettings(group) {
    return {
        name: group?.name ?? '',
        activation_strategy: Number(group?.activation_strategy ?? group_activation_strategy.NATURAL),
        generation_mode: Number(group?.generation_mode ?? group_generation_mode.SWAP),
        generation_mode_join_prefix: group?.generation_mode_join_prefix ?? '',
        generation_mode_join_suffix: group?.generation_mode_join_suffix ?? '',
        allow_self_responses: Boolean(group?.allow_self_responses),
        auto_mode_delay: group?.auto_mode_delay ?? DEFAULT_AUTO_MODE_DELAY,
        fav: normalizeFav(group?.fav),
    };
}
let groupDraft = null;
let draftAvatar = null;
let editorVersion = 0;
function publishGroupEditor() {
    if (!newUiStarted()) return;
    const group = openGroupId ? groupsStore.get(openGroupId) : null;
    newUi().groupLists.editor.show({
        ...editorSettings(group),
        ...(!openGroupId ? groupDraft : {}),
        id: openGroupId,
        session: editorVersion,
        members: (group?.members ?? newGroupMembers).length,
        auto: automaticReplies && openGroupId === selected_group,
        lore: String(chat_metadata.world_info ?? ''),
        media: groupMediaPreference(openGroupId),
        mediaGlobal: !externalMediaForbidden(),
        activeChat: Boolean(openGroupId && openGroupId === selected_group),
        customAvatar: isValidImageUrl(group?.avatar_url ?? draftAvatar?.avatar_url),
        avatar: getGroupAvatarView(group ?? draftAvatar),
        missing: [...(missingGroupMembers.get(openGroupId) ?? [])].filter(member => group?.members?.includes(member)),
    });
}

async function changeGroupSettings(patch) {
    const id = openGroupId;
    if (!id) {
        Object.assign(groupDraft, patch);
        publishGroupEditor();
        return;
    }
    const change = groupsStore.update(id, patch);
    publishGroupEditor();
    if ('name' in patch) drawName($('#rm_button_selected_ch').children('h2'), change?.entity?.thing, String(patch.name));
    await saveGroupField(id, patch, 'activation_strategy' in patch || 'generation_mode' in patch || 'fav' in patch || 'allow_self_responses' in patch, 'name' in patch);
    if ('fav' in patch) printCharactersDebounced();
}

/**
 * @param {string} groupId
 * @param {'add'|'remove'|'up'|'down'|'mute'|'unmute'} op
 * @param {string} avatar
 * @returns {Promise<boolean>}
 */
async function changeGroupMember(groupId, op, avatar) {
    try {
        const response = await fetch('/api/groups/members', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id: groupId, op, avatar }),
        });
        if (!response.ok) throw new Error(`/api/groups/members responded ${response.status}`);
        const { members, disabled_members } = await response.json();
        groupsStore.update(groupId, { members, disabled_members });
        return true;
    } catch (error) {
        console.error('Could not change a group member:', error);
        toastr.error(t`The change was not saved. Check the server console for details.`, t`Group could not be saved`);
        return false;
    }
}

/**
 * Reorders a group member up or down.
 * @param {string} groupId Group ID
 * @param {string} id Member avatar
 * @param {string} direction Direction to move the member ('up' or 'down')
 * @returns {Promise<void>} Promise that resolves when the member has been reordered
 */
async function reorderGroupMember(groupId, id, direction) {
    const thisGroup = groupsStore.get(groupId);
    const memberArray = thisGroup?.members ?? newGroupMembers;

    if (thisGroup) {
        if (await changeGroupMember(groupId, direction === 'down' ? 'down' : 'up', id) && openGroupId) {
            updateGroupAvatar(groupsStore.get(groupId));
        }
        return;
    }

    const indexOf = memberArray.indexOf(id);
    if (direction == 'down') {
        const next = memberArray[indexOf + 1];
        if (next) {
            memberArray[indexOf + 1] = memberArray[indexOf];
            memberArray[indexOf] = next;
        }
    }
    if (direction == 'up') {
        const prev = memberArray[indexOf - 1];
        if (prev) {
            memberArray[indexOf - 1] = memberArray[indexOf];
            memberArray[indexOf] = prev;
        }
    }

    await printGroupLists();
}

/** @returns {string[]} Members of the edited group, or `newGroupMembers` while creating one. */
function editorMembers() {
    const group = openGroupId ? groupsStore.get(openGroupId) : null;
    return group?.members ?? newGroupMembers;
}

/** @typedef {import('./character-list.js').CharacterList} CharacterList */
/** @typedef {import('./character-list.js').Entity} Entity */

/**
 * @param {Entity} entity
 * @returns {{ member: { disabled: boolean, queue: number, existingGroup: boolean } }}
 */
function memberFields(entity) {
    const avatar = String(entity.id);
    const queue = openGroupId === selected_group ? speaking.indexOf(avatar) + 1 : 0;
    return { member: { disabled: isGroupMemberDisabled(avatar), queue, existingGroup: Boolean(openGroupId) } };
}

/**
 * @param {Entity} entity
 * @returns {number} Position in the group's reply order; Infinity if not a member.
 */
function memberIndex(entity) {
    const index = editorMembers().indexOf(String(entity.id));
    return index === -1 ? Infinity : index;
}

const GROUP_PAGE_SIZES = [5, 10, 25, 50, 100, 200, 500, 1000];
/** Client-side sort of the members list by reply order. */
const MEMBER_ORDER = Object.freeze({
    field: 'member', label: 'Member order',
    compare: (/** @type {Entity} */ a, /** @type {Entity} */ b) => memberIndex(a) - memberIndex(b),
});
const ADD_SELECTED = Object.freeze({
    id: 'add', label: 'Add selected to the group', icon: 'fa-user-plus',
    run: (/** @type {string[]} */ avatars) => changeGroupMembers(avatars, false),
});
/** View-state key holding the group id the editor lists were built for (GROUP_EDITOR_GROUP). */
const GROUP_LISTS_GROUP = 'group_editor/group';


/**
 * Group editor lists: `candidates` (characters to add) and `members`. Created lazily, mounted when the editor first
 * shows a group, and recreated when it shows a different group.
 * @type {{ candidates: CharacterList | null, members: CharacterList | null, drawn: boolean }}
 */
const groupLists = { candidates: null, members: null, drawn: false };

/** @param {'candidates' | 'members'} kind */
function makeGroupList(kind) {
    const members = kind === 'members';
    return createCharacterList({
        view: viewHandle(members ? 'group_members' : 'group_candidates'),
        idPrefix: members ? 'group-members' : 'group-candidates',
        label: members ? t`a group's members` : t`the characters to add to a group`,
        // Sorted so reordering members doesn't change the query.
        scope: () => (members ? { ids: [...editorMembers()].sort() } : { excludeIds: [...editorMembers()] }),
        groups: false,
        folders: !members,
        sorts: members ? [MEMBER_ORDER] : [],
        nameStyles: CANDIDATE_NAME_STYLES,
        bulk: members ? false : [ADD_SELECTED],
        rows: 'group',
        rowFields: memberFields,
        rowAction: groupMemberAction,
        pageSizes: { sizes: GROUP_PAGE_SIZES, label: members ? 'Members per page' : 'Candidates per page', size: 5 },
        searchLabel: members ? 'Search group members' : 'Search characters to add',
    });
}

/**
 * Builds the list's host elements inside the editor markup: header controls, bulk actions and pagination.
 * @param {'candidates' | 'members'} kind
 * @returns {import('./character-list.js').CharacterListHosts}
 */
function groupListHosts(kind) {
    const [top, pages, rows] = kind === 'members'
        ? ['rm_group_members_header', 'rm_group_members_pagination', 'rm_group_members']
        : ['rm_group_add_members_header', 'rm_group_add_members_pagination', 'rm_group_add_members'];
    const element = (/** @type {string} */ className, tag = 'div') =>
        Object.assign(document.createElement(tag), { className });
    const sort = element('st-group-list-sort', 'span');
    const saved = element('st-group-list-saved');
    const search = element('text_pole textarea_compact width100p st-group-list-search');
    const tagFilters = element('tags rm_tag_filter');
    const folderBreadcrumbs = element('st-folder-breadcrumbs');
    const tagControls = element('rm_tag_controls');
    tagControls.append(tagFilters, folderBreadcrumbs);
    const bar = element('st-group-list-bar');
    bar.append(sort, saved);
    document.getElementById(top)?.replaceChildren(bar, search, tagControls);
    const pagination = element('st-group-list-pages');
    const bulk = kind === 'candidates' ? element('st-group-list-bulk', 'span') : null;
    document.getElementById(pages)?.replaceChildren(...(bulk ? [bulk] : []), pagination);
    return {
        rows: /** @type {HTMLElement} */ (document.getElementById(rows)),
        pagination, search, sort, saved, tagFilters, folderBreadcrumbs,
        ...(bulk ? { bulk } : {}),
    };
}

/** @returns {import('./character-list.js').CharacterList[]} Mounted editor lists. */
function drawnGroupLists() {
    return groupLists.drawn ? [groupLists.candidates, groupLists.members].filter(list => list !== null) : [];
}

/** Reprints the editor lists on their current pages, after membership changes. */
function printGroupLists() {
    return Promise.all(drawnGroupLists().map(list => list.print(false)));
}

function disposeGroupLists() {
    groupLists.candidates?.dispose();
    groupLists.members?.dispose();
    groupLists.candidates = groupLists.members = null;
    groupLists.drawn = false;
}

/**
 * Mounts the editor lists for `openGroupId`. If they were built for another group, disposes them and takes back their
 * view settings first; the main character list's view settings are untouched.
 */
async function showGroupLists() {
    const group = openGroupId ?? '';
    if (viewState(GROUP_LISTS_GROUP, undefined) !== group) {
        disposeGroupLists();
        viewHandle('group_candidates').takeBack();
        viewHandle('group_members').takeBack();
        setViewState(GROUP_LISTS_GROUP, group);
    }
    if (groupLists.drawn) {
        await printGroupLists();
        return;
    }
    const made = /** @type {const} */ (['candidates', 'members']).map((kind) => {
        const list = groupLists[kind] ??= makeGroupList(kind);
        const region = document.getElementById(kind === 'members' ? 'currentGroupMembers' : 'unaddedCharList')
            ?? undefined;
        list.mount(groupListHosts(kind), { region });
        return list;
    });
    groupLists.drawn = true;
    drawMemberPopout();
    await Promise.all(made.map(list => list.start()));
}

/**
 * Adds or removes members: via the server for a saved group, else in `newGroupMembers`.
 * @param {string[]} avatars
 * @param {boolean} remove
 */
async function changeGroupMembers(avatars, remove) {
    const id = openGroupId;
    for (const avatar of avatars) {
        if (editorMembers().includes(avatar) !== remove) continue;
        if (id) {
            if (!await changeGroupMember(id, remove ? 'remove' : 'add', avatar)) break;
        } else if (remove) {
            newGroupMembers.splice(newGroupMembers.indexOf(avatar), 1);
        } else {
            newGroupMembers.unshift(avatar);
        }
    }
    if (id && id === openGroupId) {
        if (id === selected_group) await cacheOpenGroupMembers();
        updateGroupAvatar(groupsStore.get(id));
    }
    await printGroupLists();
    publishGroupEditor();
}

/**
 * Group editor hosts and ports for page startup. Lists mount when the editor first shows a group.
 * @param {() => void} back
 */
export function groupListsUi(back) {
    return {
        editor: {
            host: document.getElementById('group-editor'),
            missing: document.getElementById('group-missing-members'),
            ...groupEditorTagsUi(),
            old: {
                text: textBox,
                async lore(name) {
                    const id = openGroupId;
                    if (!id || id !== selected_group) throw new Error(t`Open this group's chat first.`);
                    await setChatWorld(name);
                    if (id === openGroupId) publishGroupEditor();
                },
                async media(value) {
                    const id = openGroupId;
                    if (!id || id !== selected_group) throw new Error(t`Open this group's chat first.`);
                    await setGroupMediaPreference(id, value);
                    if (id === openGroupId) publishGroupEditor();
                },
                change: changeGroupSettings,
                async auto(enabled) {
                    if (!openGroupId || openGroupId !== selected_group) toastr.warning(t`Open this group's chat first.`);
                    else {
                        const error = await newUi().replies.setAutomatic(enabled);
                        if (error !== null) toastr.error(error);
                    }
                    publishGroupEditor();
                },
                async action(action) {
                    if (action === 'create') await createGroup();
                    if (action === 'delete') await onDeleteGroupClick();
                    if (action === 'scenario') await setCharacterSettingsOverrides();
                    if (action === 'restore') await restoreGroupAvatar();
                    if (action === 'crop') await adjustGroupAvatarCrop();
                    if (action === 'openLore' && openGroupId === selected_group && chat_metadata.world_info) openWorld(chat_metadata.world_info);
                    if (action === 'back') {
                        editorVersion++;
                        back();
                    }
                },
                upload: uploadGroupAvatar,
                async removeMissing(id, avatar) {
                    if (!await changeGroupMember(id, 'remove', avatar)) throw new Error(t`The change was not saved.`);
                    missingGroupMembers.get(id)?.delete(avatar);
                    publishGroupEditor();
                },
            },
        },
    };
}

/**
 * Checks if a group member is disabled.
 * @param {string} avatarId Avatar ID of the group member
 * @returns {boolean} True if the group member is disabled, false otherwise
 */
function isGroupMemberDisabled(avatarId) {
    const thisGroup = openGroupId && groupsStore.get(openGroupId);
    return Boolean(thisGroup && thisGroup.disabled_members.includes(avatarId));
}

async function onDeleteGroupClick() {
    if (!openGroupId) {
        toastr.warning(t`Currently no group selected.`);
        return;
    }
    if (is_send_press) {
        toastr.warning(t`Not so fast! Wait for the characters to stop typing before deleting the group.`);
        return;
    }

    const id = openGroupId;
    const confirm = await newUi().groupLists.confirm('delete');
    if (confirm) {
        await deleteGroup(id);
    }
}

/**
 * Opens a group creation/editing right menu.
 * @param {string|null} groupId ID of the group to select or null if creating a new group
 * @param {boolean} skipAnimation If true, skips the animation when selecting the group
 */
function select_group_chats(groupId, skipAnimation) {
    openGroupId = groupId;
    releaseUnshownGroupsSoon();
    newGroupMembers = [];
    editorVersion++;
    groupDraft = editorSettings(null);
    draftAvatar = null;
    const group = openGroupId && groupsStore.get(openGroupId);
    const groupName = group?.name ?? '';

    setMenuType(group ? 'group_edit' : 'group_create');
    publishGroupEditor();
    if (!skipAnimation) {
        selectRightMenuWithAnimation('rm_group_chats_block');
    }

    selectGroupTags(groupId);
    void showGroupLists().catch(error => console.error('[groups] showGroupLists failed:', error));

    if (!openGroupId && $('#groupAddMemberListToggle .inline-drawer-content').css('display') !== 'block') {
        $('#groupAddMemberListToggle').trigger('click');
    }

    // top bar
    if (group) {
        drawName($('#rm_button_selected_ch').children('h2'), group.thing, groupName);
    }

    eventSource.emit('groupSelected', { detail: { id: openGroupId, group: group } });
}

/**
 * Saves `file` uncropped as the group avatar.
 * @param {File} file
 * @returns {Promise<void>}
 */
async function uploadGroupAvatar(file) {
    const id = openGroupId, version = editorVersion;
    const result = await getBase64Async(file);
    if (version !== editorVersion) return;
    const [, mime = 'image/png', base64 = ''] = /^data:([^;]+);base64,(.*)$/.exec(String(result)) ?? [];
    const extension = mime.split('/')[1] ?? 'png';
    const saved = await saveUserImage(base64, String(id ?? ''), undefined, extension);
    if (showGroupAvatar(id, version, saved.path, saved)) await saveGroupField(id, { avatar_url: saved.path }, true, true);
}

/**
 * @param {string | null} id
 * @param {number} version
 * @param {string} path
 * @param {{ thumbnail?: string | null, thumbnail_still?: string | null }} thumbnails
 * @returns {boolean} True if applied to a saved group (caller should persist); false for a draft or stale `version`.
 */
function showGroupAvatar(id, version, path, thumbnails) {
    const avatarFields = { avatar_url: path, avatar_thumbnail: thumbnails.thumbnail ?? null, avatar_thumbnail_still: thumbnails.thumbnail_still ?? null };
    if (version !== editorVersion) return false;
    if (!id) { draftAvatar = avatarFields; publishGroupEditor(); return false; }
    groupsStore.update(id, avatarFields);
    publishGroupEditor();
    return true;
}

async function adjustGroupAvatarCrop() {
    const id = openGroupId, version = editorVersion;
    const path = id ? groupsStore.get(id)?.avatar_url : draftAvatar?.avatar_url;
    if (!isValidImageUrl(path)) return;
    const stored = await fetch('/api/images/get-crop', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ path }) });
    if (!stored.ok || version !== editorVersion) return;
    const chosen = await adjustCrop(path, (await stored.json()).crop ?? null);
    if (!chosen || version !== editorVersion) return;
    const response = await fetch('/api/images/crop', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ path, crop: chosen.crop }) });
    if (!response.ok) {
        toastr.error(t`The crop was not saved.`);
        return;
    }
    showGroupAvatar(id, version, path, await response.json());
}

async function restoreGroupAvatar() {
    const id = openGroupId, version = editorVersion;
    const confirm = await newUi().groupLists.confirm('restore');
    if (!confirm || version !== editorVersion) return;
    if (!id) { draftAvatar = null; publishGroupEditor(); return; }
    groupsStore.update(id, { avatar_url: '' });
    publishGroupEditor();
    await saveGroupField(id, { avatar_url: '' }, true, true);
}

/**
 * Handles a member row action. Lists of a saved group refresh via `groupsStore` updates.
 * @param {string} id
 * @param {string} action
 */
async function groupMemberAction(id, action) {
    if (action === 'remove' || action === 'add') await changeGroupMembers([id], action === 'remove');
    if (action === 'enable' || action === 'disable') await changeGroupMember(openGroupId, action === 'enable' ? 'unmute' : 'mute', id);
    if (action === 'up' || action === 'down') await reorderGroupMember(openGroupId, id, action);
    if (action === 'view' && newUiStarted()) {
        const error = await newUi().characterEditor.open(id);
        if (error !== null) toastr.warning(error);
    }
    if (action === 'speak' && charactersStore.has(id)) await Generate('normal', { force_avatar: id });
}

/**
 * Opens a group chat by its ID and updates the UI accordingly.
 * @param {string} groupId ID of the group to open
 * @param {{ inTab?: boolean, preview?: boolean }} [options] `inTab`: skip `openInChatTab` because the tab is already
 *   in place (redraw, or tab just opened). `preview`: passed to `openInChatTab`.
 * @returns {Promise<boolean>} Whether the group was opened
 */
export async function openGroupById(groupId, { inTab = false, preview = undefined } = {}) {
    if (blockWhileFieldEditing()) {
        return false;
    }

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

    select_group_chats(groupId, false);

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

async function createGroup() {
    const version = editorVersion;
    const draft = { ...groupDraft }, avatar = draftAvatar;
    let name = draft.name;
    const members = [...newGroupMembers];
    const tags = groupDraftTagIds();
    if (!members.length) return;
    const { resolved: memberCharacters } = await resolveGroupMembers(members);
    if (version !== editorVersion) return;
    const memberNames = memberCharacters.map(x => x.name).join(', ');

    if (!name) {
        name = t`Group: ${memberNames}`;
    }

    const avatarUrl = avatar?.avatar_url;

    /** @type {Omit<Group, 'id'>} */
    const groupCreateModel = {
        name: name,
        members: members,
        avatar_url: isValidImageUrl(avatarUrl) ? avatarUrl : default_avatar,
        allow_self_responses: draft.allow_self_responses,
        activation_strategy: draft.activation_strategy,
        generation_mode: draft.generation_mode,
        generation_mode_join_prefix: draft.generation_mode_join_prefix,
        generation_mode_join_suffix: draft.generation_mode_join_suffix,
        disabled_members: [],
        fav: draft.fav,
        auto_mode_delay: draft.auto_mode_delay,
    };

    const createGroupResponse = await fetch('/api/groups/create', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(groupCreateModel),
    });

    if (createGroupResponse.ok) {
        const data = await createGroupResponse.json();
        cacheGroup(data);
        if (version !== editorVersion) return;
        newGroupMembers = [];
        saveGroupDraftTags(data.id, tags);
        await getCharacters();
        if (version === editorVersion) select_rm_info('group_create', data.id);
    } else {
        toastr.error(t`The group was not created. Check the server console for details.`, t`Group could not be created`);
        console.error('Group could not be created', createGroupResponse);
    }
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

let closeMemberPopout;
/** @type {HTMLElement | null} Popout container; null while closed. */
let memberPopoutHost = null;
/** @type {(() => void) | null} */
let disposeMemberPopout = null;

/** Re-renders the members list into the open popout. */
function drawMemberPopout() {
    if (!memberPopoutHost) return;
    disposeMemberPopout?.();
    const drawn = groupLists.drawn ? groupLists.members?.ui() : null;
    disposeMemberPopout = drawn ? newUi().groupLists.popout(memberPopoutHost, drawn) : null;
}

function doCurMemberListPopout() {
    if (closeMemberPopout) { closeMemberPopout(); return; }
    const element = $('<div id="groupMemberListPopout" class="draggable"></div>');
    const bar = $('<div class="panelControlBar flex-container"></div>');
    bar.append('<div id="groupMemberListPopoutheader" class="fa-solid fa-grip drag-grabber hoverglow"></div>');
    const close = $('<button type="button" id="groupMemberListPopoutClose" class="fa-solid fa-circle-xmark hoverglow"></button>').attr('aria-label', t`Close`);
    bar.append(close);
    const host = document.createElement('div');
    host.className = 'st-group-member-popout flex-container flexFlowColumn flex1';
    element.append(bar).append(host);
    (document.getElementById('movingDivs') ?? document.body).append(element[0]);
    memberPopoutHost = host;
    drawMemberPopout();
    let closing = false;
    closeMemberPopout = () => {
        if (closing) return;
        closing = true;
        disposeMemberPopout?.();
        disposeMemberPopout = null;
        memberPopoutHost = null;
        element.fadeOut(animation_duration, () => { element.remove(); closeMemberPopout = undefined; });
    };
    close.on('click', closeMemberPopout);
    dragElement(element);
    element.fadeIn(animation_duration);
}

jQuery(() => {
    // Create the lists at settings load, before the editor mounts them, so tags.js restoreSavedTagFilters sees their
    // saved tag filters along with the character list's and can drop filters on deleted tags.
    eventSource.on(event_types.SETTINGS_LOADED, () => {
        for (const kind of /** @type {const} */ (['candidates', 'members'])) groupLists[kind] ??= makeGroupList(kind);
    });
    eventSource.on(event_types.CHAT_CHANGED, publishGroupEditor);
    eventSource.on(event_types.SETTINGS_UPDATED, publishGroupEditor);
    $(document).on('click', '.group_select:not([data-search-result-id])', async function () {
        const groupId = $(this).attr('data-grid');
        await openGroupById(groupId);
    });
    $('#groupCurrentMemberPopoutButton').on('click', event => {
        event.stopPropagation();
        doCurMemberListPopout();
    });
});
