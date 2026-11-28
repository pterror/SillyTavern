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
import { getLastMessageId } from './macros.js';
import { Popup } from './popup.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { commonEnumProviders } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { characterTagIds, saveGroupDraftTags } from './tags.js';
import { renderTemplateAsync } from './templates.js';
import { t } from './i18n.js';

import {
    isTrueBoolean,
} from './utils.js';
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
 * @property {string} bookmark The bookmark's id.
 * @property {string} label The name the bookmark got.
 * @property {string} node_id The message it names.
 * @property {import('../script.js').OpenedChat} [opened] With `open`: the chat after the tab went to its message.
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
 * Creates a new branch from the message with the given ID
 * @param {number} mesId Message ID
 * @param {{swipeId?: number|null}} [options={}] Branch options
 * @returns {Promise<string?>} Branch file name
 */
async function branchChat(mesId, { swipeId = null } = {}) {
    if (getSelectionState().type === 'none') {
        toastr.info('No character selected.', 'Create Branch');
        return null;
    }

    return openBranch(await makeBranch(mesId, { swipeId, open: true }));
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

function registerBookmarksSlashCommands() {
    /**
     * @param {string} context - used as the toast title on failure.
     */
    function validateMessageId(mesId, context) {
        if (isNaN(mesId)) {
            toastr.warning('Invalid message ID was provided', context);
            return false;
        }
        if (!chat[mesId]) {
            toastr.warning(`Message for id ${mesId} not found`, context);
            return false;
        }
        return true;
    }

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'branch-create',
        returns: 'Name of the new branch',
        callback: async (args, text) => {
            const mesId = Number(args.mesId ?? text ?? getLastMessageId());
            if (!validateMessageId(mesId, 'Create Branch')) return '';

            const branchName = await branchChat(mesId);
            return branchName ?? '';
        },
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Message ID',
                typeList: [ARGUMENT_TYPE.NUMBER],
                enumProvider: commonEnumProviders.messages(),
            }),
        ],
        helpString: `
        <div>
            Create a new branch from the selected message. If no message id is provided, will use the last message.
        </div>
        <div>
            Creating a branch will automatically choose a name for the branch.<br />
            After creating the branch, the branch chat will be automatically opened.
        </div>
        <div>
            Use Checkpoints and <code>/checkpoint-create</code> instead if you do not want to jump to the new chat.
        </div>`,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'checkpoint-create',
        returns: 'Name of the new checkpoint',
        callback: async (args, text) => {
            const mesId = Number(args.mesId ?? getLastMessageId());
            if (!validateMessageId(mesId, 'Create Checkpoint')) return '';

            if (typeof text !== 'string') {
                toastr.warning('Checkpoint name must be a string or empty', 'Create Checkpoint');
                return '';
            }

            const checkPointName = await createNewBookmark(mesId, { forceName: text });
            return checkPointName ?? '';
        },
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'mesId',
                description: 'Message ID',
                typeList: [ARGUMENT_TYPE.NUMBER],
                enumProvider: commonEnumProviders.messages(),
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Checkpoint name',
                typeList: [ARGUMENT_TYPE.STRING],
            }),
        ],
        helpString: `
        <div>
            Create a new checkpoint for the selected message with the provided name. If no message id is provided, will use the last message.<br />
            Leave the checkpoint name empty to auto-generate one.
        </div>
        <div>
            A created checkpoint will be permanently linked with the message.<br />
            If a checkpoint already exists, the link to it will be overwritten.<br />
            After creating the checkpoint, the checkpoint chat can be opened with the checkpoint flag,
            using the <code>/go</code> command with the checkpoint name or the <code>/checkpoint-go</code> command on the message.
        </div>
        <div>
            Use Branches and <code>/branch-create</code> instead if you do want to jump to the new chat.
        </div>
        <div>
            <strong>Example:</strong>
            <ul>
                <li>
                    <pre><code>/checkpoint-create mes={{lastCharMessage}} Checkpoint for char reply | /setvar key=rememberCheckpoint {{pipe}}</code></pre>
                    Will create a new checkpoint to the latest message of the current character, and save it as a local variable for future use.
                </li>
            </ul>
        </div>`,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'checkpoint-go',
        returns: 'Name of the checkpoint',
        callback: async (args, text) => {
            const mesId = Number(args.mesId ?? text ?? getLastMessageId());
            if (!validateMessageId(mesId, 'Open Checkpoint')) return '';

            const checkPointName = chat[mesId].extra?.bookmark_link;
            const owner = openChatOwner();
            if (!checkPointName || !owner || !isStoredNodeId(chat[mesId].node_id)) {
                toastr.warning('No checkpoint is linked to the selected message', 'Open Checkpoint');
                return '';
            }

            await openChatAt(owner, chat[mesId].node_id);
            return checkPointName;
        },
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Message ID',
                typeList: [ARGUMENT_TYPE.NUMBER],
                enumProvider: commonEnumProviders.messages(),
            }),
        ],
        helpString: `
        <div>
            Open the checkpoint linked to the selected message. If no message id is provided, will use the last message.
        </div>
        <div>
            Use <code>/checkpoint-get</code> if you want to make sure that the selected message has a checkpoint.
        </div>`,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'checkpoint-get',
        returns: 'Name of the chat',
        callback: async (args, text) => {
            const mesId = Number(args.mesId ?? text ?? getLastMessageId());
            if (!validateMessageId(mesId, 'Get Checkpoint')) return '';

            const checkPointName = chat[mesId].extra?.bookmark_link;
            return checkPointName ?? '';
        },
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Message ID',
                typeList: [ARGUMENT_TYPE.NUMBER],
                enumProvider: commonEnumProviders.messages(),
            }),
        ],
        helpString: `
        <div>
            Get the name of the checkpoint linked to the selected message. If no message id is provided, will use the last message.<br />
            If no checkpoint is linked, the result will be empty.
        </div>`,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'checkpoint-list',
        returns: 'JSON array of all existing checkpoints in this chat, as an array',
        /** @param {{links?: string}} args @returns {Promise<string>} */
        callback: async (args, _) => {
            const result = Object.entries(chat)
                .filter(([_, message]) => message.extra?.bookmark_link)
                .map(([mesId, message]) => isTrueBoolean(args.links) ? message.extra.bookmark_link : Number(mesId));
            return JSON.stringify(result);
        },
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'links',
                description: 'Get a list of all links / chat names of the checkpoints, instead of the message ids',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                enumList: commonEnumProviders.boolean('trueFalse')(),
                defaultValue: 'false',
            }),
        ],
        helpString: `
        <div>
            List all existing checkpoints in this chat.
        </div>
        <div>
            Returns a list of all message ids that have a checkpoint, or all checkpoint links if <code>links</code> is set to <code>true</code>.<br />
            The value will be a JSON array.
        </div>`,
    }));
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
        if (await openChatAt(owner, listed.node_id)) $('#shadow_select_chat_popup').css('display', 'none');
    });

    registerBookmarksSlashCommands();
}
