import {
    getCurrentCharacter,
    getSelectionState,
    system_message_types,
    characterAvatar,
    characterThumbnail,
    updateMessage,
    isStoredNodeId,
    isProvisionalNodeId,
    takeOpenedChat,
    chatOpenAsk,
    chatOpenRejected,
    adoptStored,
    firstMessageForRequest,
    messageIdOf,
    updateMessageBookmarkButton,
    openChatAt,
    openChatOwner,
    showMoreMessages,
    showOpenedCharacterChat,
} from '../script.js';
import { getCharacters } from './character-list.js';
import { siblingsOf } from './chat-store.js';
import { siblingNodeIdAt } from './node-navigation.js';
import { chat_metadata, chat } from './chat-state.js';
import { setActiveGroup } from './app-selection-state.js';
import { getRequestHeaders } from './request-headers.js';
import { cacheGroup } from './group-store.js';
import {
    DEFAULT_AUTO_MODE_DELAY,
    group_activation_strategy,
    group_generation_mode,
    openGroupById,
    selected_group,
    showOpenedGroupChat,
} from './group-chats.js';
import { Popup } from './popup.js';
import { characterTagIds, saveGroupDraftTags } from './tags.js';
import { renderTemplateAsync } from './templates.js';
import { t } from './i18n.js';
import { normalizeFav } from './hash-utils.js';

async function getBookmarkName({ isReplace = false, forceName = null } = {}) {
    const suggestion = await fetch('/api/chats/bookmark-name', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(_labelOwner()) });
    if (!suggestion.ok) {
        toastr.error('Could not suggest a bookmark name.', 'Bookmark');
        return null;
    }
    const suggestedName = String((await suggestion.json()).name);

    const body = await renderTemplateAsync('createCheckpoint', { isReplace: isReplace, suggestedName: suggestedName });
    let name = forceName ?? await Popup.show.input('Bookmark', body, suggestedName);
    if (name === '') {
        name = suggestedName;
    }
    if (!name) {
        return null;
    }

    return name;
}

export function showBookmarksButtons() {
    try {
        if (selected_group) {
            $('#option_convert_to_group').hide();
        } else {
            $('#option_convert_to_group').show();
        }
    } catch {
        $('#option_convert_to_group').hide();
    }
}

function _labelOwner() {
    return selected_group ? { group_id: selected_group } : { avatar_url: getCurrentCharacter()?.avatar };
}

/**
 * @typedef {object} MadeBookmark
 * @property {string} bookmark Bookmark id
 * @property {string} label Final label, after any uniqueness suffix
 * @property {string} node_id Bookmarked message
 * @property {import('../script.js').OpenedChat} [opened] Set when `open` was passed: the chat opened at that message
 */

/**
 * @param {number} mesId
 * @param {object} options
 * @param {string} [options.label]
 * @param {string|null} [options.nodeId]
 * @param {boolean} [options.unique]
 * @param {string|null} [options.alsoNodeId]
 * @param {boolean} [options.open]
 * @returns {Promise<MadeBookmark|null>}
 */
async function requestBookmark(mesId, { label, nodeId = null, unique = false, alsoNodeId = null, open = false }) {
    const owner = _labelOwner();
    const message = chat[mesId];
    /** @type {Record<string, unknown>} */
    const body = {
        ...owner,
        ...(label === undefined ? {} : { label }),
        unique,
    };
    if (nodeId) {
        body.node_id = nodeId;
    } else if (isStoredNodeId(message?.node_id)) {
        body.node_id = message.node_id;
    } else if (isProvisionalNodeId(message?.node_id)) {
        const firstMessage = firstMessageForRequest(mesId);
        if (!firstMessage) return null;
        Object.assign(body, firstMessage);
    } else {
        return null;
    }
    if (alsoNodeId) body.also_node_id = alsoNodeId;
    if (open) {
        body.open = true;
        Object.assign(body, chatOpenAsk(owner));
    }
    const response = await fetch('/api/chats/bookmark', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) }).catch(() => null);
    if (!response?.ok) {
        if (open) chatOpenRejected(owner);
        return null;
    }
    const madeBookmark = await response.json();
    adoptStored(madeBookmark.stored);
    if (madeBookmark.opened) takeOpenedChat(owner, madeBookmark.opened);
    else if (open) chatOpenRejected(owner);
    return madeBookmark;
}

export async function createBranch(mesId, { swipeId = null } = {}) {
    return (await makeBranch(mesId, { swipeId }))?.label ?? undefined;
}

/**
 * @param {number} mesId
 * @param {{ swipeId?: number|null, open?: boolean, alsoLabelCurrent?: boolean }} [options]
 * @returns {Promise<MadeBookmark|null|undefined>}
 */
async function makeBranch(mesId, { swipeId = null, open = false, alsoLabelCurrent = false } = {}) {
    if (!chat.length) {
        toastr.warning('The chat is empty.', 'Branch creation failed');
        return;
    }

    if (mesId < 0 || mesId >= chat.length) {
        toastr.warning('Invalid message ID.', 'Branch creation failed');
        return;
    }

    const lastMes = chat[mesId];
    const selectedSwipeId = swipeId === null ? null : Number(swipeId);

    if (selectedSwipeId !== null && (!Number.isInteger(selectedSwipeId) || selectedSwipeId < 0 || selectedSwipeId >= siblingsOf(lastMes).count)) {
        toastr.warning('Invalid swipe ID.', 'Branch creation failed');
        return;
    }

    if (isStoredNodeId(lastMes?.node_id) || isProvisionalNodeId(lastMes?.node_id)) {
        /** @type {string|null} */
        let nodeId = null;
        if (selectedSwipeId !== null) {
            const swipeNodeId = selectedSwipeId === siblingsOf(lastMes).index ? lastMes.node_id : await siblingNodeIdAt(Number(mesId), selectedSwipeId);
            if (!isStoredNodeId(swipeNodeId)) {
                toastr.warning('Could not prepare the selected swipe for branching.', 'Branch creation failed');
                return;
            }
            nodeId = swipeNodeId;
        }
        const currentNodeId = chat[mesId]?.node_id;
        const madeBookmark = await requestBookmark(mesId, {
            nodeId,
            unique: true,
            alsoNodeId: alsoLabelCurrent && nodeId !== null && isStoredNodeId(currentNodeId) ? currentNodeId : null,
            open,
        });
        if (!madeBookmark) {
            toastr.error('Could not name that point.', 'Branch creation failed');
            return;
        }

        if (chat[mesId] === lastMes || chat[mesId]?.node_id === lastMes.node_id) {
            const extra = typeof lastMes.extra === 'object' ? { ...lastMes.extra } : {};
            const branches = Array.isArray(extra.branches) ? [...extra.branches] : [];
            if (!branches.includes(madeBookmark.label)) branches.push(madeBookmark.label);
            extra.branches = branches;
            updateMessage(mesId, { extra });
        }
        return madeBookmark;
    }

    toastr.warning('That message isn\'t saved yet. Try again once it is.', 'Branch creation failed');
    return;
}

/**
 * Creates a new bookmark for a message.
 * @param {number} mesId
 * @param {object} [options={}]
 * @param {string?} [options.forceName] - forced name instead of prompting.
 * @returns {Promise<string?>}
 */
export async function createNewBookmark(mesId, { forceName = null } = {}) {
    if (getSelectionState().type === 'none') {
        toastr.info('No character selected.', 'Bookmark');
        return null;
    }
    if (!chat.length) {
        toastr.warning('The chat is empty.', 'Bookmark');
        return null;
    }
    if (!chat[mesId]) {
        toastr.warning('Invalid message ID.', 'Bookmark');
        return null;
    }

    const lastMes = chat[mesId];

    if (typeof lastMes.extra !== 'object') {
        lastMes.extra = {};
    }

    const isReplace = lastMes.extra.bookmark_link;

    let name = await getBookmarkName({ isReplace: isReplace, forceName: forceName });
    if (!name) {
        return null;
    }

    if (isStoredNodeId(lastMes.node_id) || isProvisionalNodeId(lastMes.node_id)) {
        const madeBookmark = await requestBookmark(mesId, { label: name });
        if (!madeBookmark) {
            toastr.error('Could not save the bookmark.', 'Bookmark');
            return null;
        }

        const extra = typeof chat[mesId]?.extra === 'object' ? { ...chat[mesId].extra } : {};
        extra.bookmark_link = madeBookmark.label;
        const updated = updateMessage(mesId, { extra });
        if (updated) updateMessageBookmarkButton(updated, $(`#chat .mes[mesid="${mesId}"]`));
        toastr.success('Bookmarked. It shows up in the chat list.', 'Bookmark', { timeOut: 6000 });
        return madeBookmark.label;
    }

    toastr.warning('That message isn\'t saved yet. Try again once it is.', 'Bookmark');
    return null;
}


export async function convertSoloToGroupChat() {
    if (selected_group) {
        console.log('Already in group. No need for conversion');
        return;
    }

    if (!getCurrentCharacter()) {
        console.log('Need to have a character selected');
        return;
    }

    const confirm = await Popup.show.confirm(t`Convert to group chat`, t`Are you sure you want to convert this chat to a group chat?` + '<br />' + t`This cannot be reverted.`);
    if (!confirm) {
        return;
    }

    const character = getCurrentCharacter();

    const groupChat = [...chat].map(m => structuredClone(m));

    const name = `Group: ${character.name}`;
    const avatar = characterThumbnail(character);
    const members = [character.avatar];
    const favChecked = normalizeFav(character.fav);
    /** @type {ChatMetadata} */
    const metadata = Object.assign({}, chat_metadata);
    /** @type {Omit<Group, 'id'>} */
    const groupCreateModel = {
        name: name,
        members: members,
        avatar_url: avatar,
        allow_self_responses: false,
        activation_strategy: group_activation_strategy.NATURAL,
        disabled_members: [],
        fav: favChecked,
        generation_mode: group_generation_mode.SWAP,
        auto_mode_delay: DEFAULT_AUTO_MODE_DELAY,
    };

    const sourceTagIds = characterTagIds();
    const createGroupResponse = await fetch('/api/groups/create', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(groupCreateModel),
    });

    if (!createGroupResponse.ok) {
        console.error('Group creation unsuccessful');
        toastr.error(t`The group was not created. Check the server console for details.`, t`Group could not be created`);
        return;
    }

    /** @type {Group} */
    const group = cacheGroup(await createGroupResponse.json());

    // Convert tags list and assign to group
    saveGroupDraftTags(group.id, sourceTagIds);

    // Update chars list
    await getCharacters();

    const messages = groupChat.map(message => {
        delete message.node_id;
        if (!message.is_user && !message.is_system && message.extra?.type !== system_message_types.NARRATOR && message.force_avatar === undefined) {
            if (!message.extra || typeof message.extra !== 'object') {
                message.extra = {};
            }
            message.name = character.name;
            message.original_avatar = character.avatar;
            Object.assign(message, characterAvatar(character));
        }
        return message;
    });

    if (messages.length) {
        const [opening, ...rest] = messages;
        const copied = await fetch('/api/chats/message/append', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                group_id: group.id,
                first_message: { refs: ['opening'], messages: [opening] },
                messages: rest,
                page_metadata: { ref: 'metadata', target: null, set: metadata, unset: [] },
            }),
        });
        if (!copied.ok) {
            console.error('Group chat creation unsuccessful');
            toastr.error('Group chat creation unsuccessful');
            return;
        }
    }

    // Click on the freshly selected group to open it
    setActiveGroup(group.id);
    await openGroupById(group.id);
}

/**
 * @param {MadeBookmark|null|undefined} made
 * @returns {Promise<string|null>}
 */
async function openBranch(made) {
    if (!made?.label) {
        return null;
    }
    if (made.opened) {
        if (selected_group) await showOpenedGroupChat(selected_group, made.opened);
        else await showOpenedCharacterChat(made.opened);
    }
    return made.label;
}

/**
 * @param {number} mesId
 * @param {{swipeId?: number|null}} [options={}]
 * @returns {Promise<string?>}
 */
export async function forkChat(mesId, { swipeId = null } = {}) {
    if (getSelectionState().type === 'none') {
        toastr.info('No character selected.', 'Create Fork');
        return null;
    }

    return openBranch(await makeBranch(mesId, { swipeId, open: true, alsoLabelCurrent: !selected_group }));
}

export function initBookmarks() {
    $('#option_convert_to_group').on('click', convertSoloToGroupChat);

    $(document).on('click', '.mes_bookmark_add', function (e) {
        e.stopPropagation();
        void createNewBookmark(messageIdOf(this));
    });

    $(document).on('click', '.select_chat_block', async function () {
        /** @type {import('../script.js').ChatListRow|undefined} */
        const listed = $(this).data('row');
        const owner = openChatOwner();
        if (!listed || !owner) return;
        if (!await openChatAt(owner, listed.node_id)) {
            toastr.error(t`The bookmark could not be opened.`);
            return;
        }
        $('#shadow_select_chat_popup').hide();
        const mesId = chat.findIndex(message => message.node_id === listed.node_id);
        if (mesId === -1) return;
        const firstShown = Number($('#chat > .mes').first().attr('mesid'));
        if (mesId < firstShown) await showMoreMessages(firstShown - mesId);
        requestAnimationFrame(() => {
            document.querySelector(`#chat .mes[mesid="${mesId}"]`)?.scrollIntoView({ block: 'nearest' });
        });
    });
}
