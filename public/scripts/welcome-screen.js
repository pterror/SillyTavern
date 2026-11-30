import {
    addOneMessage,
    closeCurrentChat,
    deleteChatListRow,
    displayVersion,
    doNewChat,
    getCurrentCharacter,
    getSelectionState,
    getSystemMessageByType,
    characterAvatar,
    characterThumbnail,
    is_send_press,
    nameChatListRow,
    neutralCharacterName,
    newAssistantChat,
    openChatAt,
    removeMessageElements,
    saveSettingsDebounced,
    selectCharacterByAvatar,
    system_avatar,
    system_message_types,
} from '../script.js';
import { getCharacters, printCharactersDebounced } from './character-list.js';
import { chat } from './chat-state.js';
import { setActiveCharacter, setActiveGroup } from './app-selection-state.js';
import { getRequestHeaders } from './request-headers.js';
import { charactersStore } from './character-store.js';
import { characterRepository } from './character-repository.js';
import { event_types, eventSource } from './events.js';
import { getGroupAvatar, is_group_generating } from './group-chats.js';
import { getGroupRows } from './group-store.js';
import { t } from './i18n.js';
import { callGenericPopup, POPUP_TYPE } from './popup.js';
import { getMessageTimeStamp } from './RossAscends-mods.js';
import { renderTemplateAsync } from './templates.js';
import { accountStorage } from './util/AccountStorage.js';
import { viewStorage } from './view-state.js';
import { clamp, flashHighlight, isElementInViewport, timestampToMoment } from './utils.js';
import { addNameStyles, drawName, setNameStyles } from './names.js';
import { RECENT_NAME_STYLES } from './name-scopes.js';
import { focusChatBox } from './chat-box.js';
import { chatOpenCount } from './chat-open-parts.js';
import { watchChatContent } from './chat-pin.js';

const assistantAvatarKey = 'assistant';
const pinnedChatsKey = 'pinnedChats';
const recentChatsSettingsKey = 'recentChatsSettings';
const defaultAssistantAvatar = 'default_Assistant.png';

const DEFAULT_MAX_DISPLAYED = 15;
const DEFAULT_COLLAPSED_DISPLAYED = 3;

/**
 * Gets the current recent chats settings from the view state.
 * @returns {{ maxDisplayed: number, collapsedDisplayed: number }}
 */
function getRecentChatsSettings() {
    const value = viewStorage.getItem(recentChatsSettingsKey);
    if (value) {
        try {
            const parsed = JSON.parse(value);
            return {
                maxDisplayed: Math.max(1, parseInt(parsed.maxDisplayed) || DEFAULT_MAX_DISPLAYED),
                collapsedDisplayed: Math.max(1, parseInt(parsed.collapsedDisplayed) || DEFAULT_COLLAPSED_DISPLAYED),
            };
        } catch {
            // Ignore parse errors
        }
    }
    return { maxDisplayed: DEFAULT_MAX_DISPLAYED, collapsedDisplayed: DEFAULT_COLLAPSED_DISPLAYED };
}

/**
 * Saves recent chats settings to the view state.
 * @param {{ maxDisplayed: number, collapsedDisplayed: number }} settings
 */
function saveRecentChatsSettings(settings) {
    viewStorage.setItem(recentChatsSettingsKey, JSON.stringify(settings));
}

/**
 * @typedef {Pick<RecentChat, 'group' | 'avatar' | 'node_id'>} PinnedChat
 */

/**
 * Manages pinned chat storage and operations.
 */
class PinnedChatsManager {
    /** @type {Record<string, PinnedChat> | null} */
    static #cachedState = null;

    /**
     * Initializes the cached state from storage.
     * Should be called once on app init.
     */
    static init() {
        this.#cachedState = this.#loadFromStorage();
    }

    /**
     * Loads state from storage.
     * @returns {Record<string, PinnedChat>}
     */
    static #loadFromStorage() {
        const pinnedState = /** @type {Record<string, PinnedChat>} */ ({});
        const value = accountStorage.getItem(pinnedChatsKey);
        if (value) {
            try {
                for (const [key, pin] of Object.entries(JSON.parse(value))) {
                    if (typeof pin?.node_id === 'string') pinnedState[key] = pin;
                }
            } catch (error) {
                console.warn('Failed to parse pinned chats from storage.', error);
            }
        }
        return pinnedState;
    }

    /**
     * Generates a key for pinned chat storage.
     * @param {Partial<RecentChat>} recentChat Recent chat data
     * @returns {string} Key for pinned chat storage
     */
    static getKey(recentChat) {
        return `${recentChat.group ? 'group_' + recentChat.group : ''}${recentChat.avatar ? 'char_' + recentChat.avatar : ''}_${recentChat.node_id}`;
    }

    /**
     * Gets the pinned chat state from cache.
     * @returns {Record<string, PinnedChat>}
     */
    static getState() {
        if (this.#cachedState === null) {
            this.#cachedState = this.#loadFromStorage();
        }
        return this.#cachedState;
    }

    /**
     * Saves the pinned chat state to storage and updates cache.
     * @param {Record<string, PinnedChat>} state The state to save
     */
    static #saveState(state) {
        this.#cachedState = state;
        accountStorage.setItem(pinnedChatsKey, JSON.stringify(state));
    }

    /**
     * Checks if a chat is pinned.
     * @param {RecentChat} recentChat Recent chat data
     * @returns {boolean} True if the chat is pinned, false otherwise
     */
    static isPinned(recentChat) {
        const pinKey = this.getKey(recentChat);
        const pinState = this.getState();
        return pinKey in pinState;
    }

    /**
     * Toggles the pinned state of a chat.
     * @param {RecentChat} recentChat Recent chat data
     * @param {boolean} pinned New pinned state
     */
    static toggle(recentChat, pinned) {
        const pinKey = this.getKey(recentChat);
        const pinState = { ...this.getState() };
        if (pinned) {
            pinState[pinKey] = {
                group: recentChat.group,
                avatar: recentChat.avatar,
                node_id: recentChat.node_id,
            };
        } else {
            delete pinState[pinKey];
        }
        this.#saveState(pinState);
    }

    /**
     * Gets all pinned chats.
     * @returns {PinnedChat[]}
     */
    static getAll() {
        const pinState = this.getState();
        return Object.values(pinState);
    }
}

/**
 * @returns {string}
 */
export function getPermanentAssistantAvatar() {
    return accountStorage.getItem(assistantAvatarKey) ?? defaultAssistantAvatar;
}

/**
 * @returns {Promise<Character|undefined>}
 */
async function loadPermanentAssistant() {
    const avatar = getPermanentAssistantAvatar();
    const character = await characterRepository.full(avatar);
    if (character || avatar === defaultAssistantAvatar) {
        return character;
    }
    accountStorage.removeItem(assistantAvatarKey);
    return characterRepository.full(defaultAssistantAvatar);
}

/**
 * Opens a welcome screen if no chat is currently active.
 * @param {object} param Additional parameters
 * @param {boolean} [param.force] If true, forces clearing of the welcome screen.
 * @param {boolean} [param.expand] If true, expands the recent chats section.
 * @returns {Promise<void>}
 */
async function openWelcomeScreen({ force = false, expand = false } = {}) {
    if (getSelectionState().type !== 'none' || (chat.length > 0 && !force)) {
        return;
    }
    const open = chatOpenCount();

    const [recentChats, assistant] = await Promise.all([
        getRecentChats(),
        loadPermanentAssistant().catch((error) => {
            console.error('Could not load the welcome page assistant:', error);
            return undefined;
        }),
    ]);
    const stillCurrent = () => getSelectionState().type === 'none' && chatOpenCount() === open;
    if (!stillCurrent()) {
        console.debug('Chat changed while fetching recent chats.');
        return;
    }
    listedRecentChats = recentChats;

    if (force) {
        console.debug('Forcing welcome screen open.');
        chat.splice(0, chat.length);
        removeMessageElements();
        $('#chat').empty();
    }

    if (!await sendWelcomePanel(recentChats, expand, { stillCurrent })) return;
    sendAssistantMessage(assistant);
    sendWelcomePrompt();
}

/**
 * Returns a greeting message for the assistant based on the character.
 * @param {Character} character Character data
 * @returns {string} Greeting message
*/
function getAssistantGreeting(character) {
    const defaultGreeting = t`If you're connected to an API, try asking me something!` + '\n***\n' + t`**Hint:** Set any character as your welcome page assistant from their "More..." menu.`;

    if (!character) {
        return defaultGreeting;
    }

    return character.first_mes || defaultGreeting;
}

/** @param {Character|undefined} character */
function sendAssistantMessage(character) {
    const name = character ? character.name : neutralCharacterName;
    const avatar = character ? characterAvatar(character) : { force_avatar: system_avatar, force_avatar_url: undefined };
    const greeting = getAssistantGreeting(character);

    const message = {
        name: name,
        ...avatar,
        mes: greeting,
        is_system: false,
        is_user: false,
        send_date: getMessageTimeStamp(),
        extra: {
            type: system_message_types.ASSISTANT_MESSAGE,
            swipeable: false,
        },
    };

    chat.push(message);
    addOneMessage(message, { scroll: false });
}

function sendWelcomePrompt() {
    const message = getSystemMessageByType(system_message_types.WELCOME_PROMPT);
    chat.push(message);
    addOneMessage(message, { scroll: false });
}

/** @type {RecentChat[]} */
let listedRecentChats = [];
let recentChatsNext = null;
/** @type {Map<string, Group>} */
const recentChatGroups = new Map();

async function loadOlderRecentChats() {
    if (recentChatsNext === null) return;
    const older = await getRecentChats({ before: recentChatsNext });
    const known = new Set(listedRecentChats.map(c => `${c.avatar}|${c.group}|${c.node_id}`));
    listedRecentChats = [...listedRecentChats, ...older.filter(c => !known.has(`${c.avatar}|${c.group}|${c.node_id}`))];
    await sendWelcomePanel(listedRecentChats, true, { replace: true });
}

/**
 * Sends the welcome panel to the chat.
 * @param {RecentChat[]} chats List of recent chats
 * @param {boolean} [expand=false] If true, expands the recent chats section
 * @param {{ replace?: boolean, stillCurrent?: () => boolean }} [options] `replace`: draw it again where it is;
 * `stillCurrent`: false once the chat it was drawn for is no longer the open one
 * @returns {Promise<boolean>} Whether it was drawn
 */
async function sendWelcomePanel(chats, expand = false, { replace = false, stillCurrent = () => true } = {}) {
    try {
        const chatElement = document.getElementById('chat');
        if (!chatElement) {
            console.error('Chat element not found');
            return false;
        }
        const templateData = {
            chats,
            empty: !chats.length,
            version: displayVersion,
            more: chats.some(chat => chat.hidden),
            older: recentChatsNext !== null,
            olderHidden: chats.some(chat => chat.hidden),
        };
        const template = await renderTemplateAsync('welcomePanel', templateData);
        const fragment = document.createRange().createContextualFragment(template);
        fragment.querySelectorAll('.recentChat').forEach((element, i) => {
            const recentChat = chats[i];
            if (!recentChat) return;
            const characterName = element.querySelector('.characterName');
            if (characterName) drawName(characterName, recentChat.thing, recentChat.char_name);
            const label = element.querySelector('.recentChatLabel');
            if (label) drawName(label, recentChat.label ? recentChat.label_thing : recentChat.thing, recentChat.display_name);
        });
        fragment.querySelectorAll('.welcomePanel').forEach((root) => {
            const recentHiddenClass = 'recentHidden';
            const recentHiddenKey = 'WelcomePage_RecentChatsHidden';
            if (viewStorage.getItem(recentHiddenKey) === 'true') {
                root.classList.add(recentHiddenClass);
            }
            root.querySelectorAll('.showRecentChats').forEach((button) => {
                button.addEventListener('click', () => {
                    root.classList.remove(recentHiddenClass);
                    viewStorage.setItem(recentHiddenKey, 'false');
                });
            });
            root.querySelectorAll('.hideRecentChats').forEach((button) => {
                button.addEventListener('click', () => {
                    root.classList.add(recentHiddenClass);
                    viewStorage.setItem(recentHiddenKey, 'true');
                });
            });
            root.querySelectorAll('.recentChatsSettings').forEach((button) => {
                button.addEventListener('click', async (event) => {
                    event.stopPropagation();
                    await openRecentChatsSettingsPopup();
                });
            });
        });
        /** @param {Element} item */
        const recentChatOf = item => chats.find(c => c.node_id === item.getAttribute('data-node') && c.avatar === item.getAttribute('data-avatar') && c.group === item.getAttribute('data-group'));
        fragment.querySelectorAll('.recentChat').forEach((item) => {
            item.addEventListener('click', () => {
                const recentChat = recentChatOf(item);
                if (recentChat) void openRecentChat(recentChat);
            });
        });
        const hiddenChats = fragment.querySelectorAll('.recentChat.hidden, .loadOlderChats.hidden');
        fragment.querySelectorAll('button.showMoreChats').forEach((button) => {
            const showRecentChatsTitle = t`Show more recent chats`;
            const hideRecentChatsTitle = t`Show less recent chats`;

            button.setAttribute('title', showRecentChatsTitle);
            button.addEventListener('click', () => {
                const rotate = button.classList.contains('rotated');
                hiddenChats.forEach((chatItem) => {
                    chatItem.classList.toggle('hidden', rotate);
                });
                button.classList.toggle('rotated', !rotate);
                button.setAttribute('title', rotate ? showRecentChatsTitle : hideRecentChatsTitle);
            });
        });
        fragment.querySelectorAll('button.loadOlderChats').forEach((button) => {
            button.addEventListener('click', () => void loadOlderRecentChats());
        });
        fragment.querySelectorAll('button.openTemporaryChat').forEach((button) => {
            button.addEventListener('click', async () => {
                await closeCurrentChat();
                await newAssistantChat({ temporary: true });
                focusChatBox();
            });
        });
        fragment.querySelectorAll('.recentChat.group').forEach((groupChat) => {
            const groupId = groupChat.getAttribute('data-group');
            const group = recentChatGroups.get(groupId);
            if (group) {
                const avatar = groupChat.querySelector('.avatar');
                if (!avatar) {
                    return;
                }
                const groupAvatar = getGroupAvatar(group);
                $(avatar).replaceWith(groupAvatar);
            }
        });
        fragment.querySelectorAll('.recentChat .renameChat').forEach((renameButton) => {
            renameButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const chatItem = renameButton.closest('.recentChat');
                const recentChat = chatItem ? recentChatOf(chatItem) : undefined;
                if (recentChat) void renameRecentChat(recentChat);
            });
        });
        fragment.querySelectorAll('.recentChat .deleteChat').forEach((deleteButton) => {
            deleteButton.addEventListener('click', (event) => {
                event.stopPropagation();
                const chatItem = deleteButton.closest('.recentChat');
                const recentChat = chatItem ? recentChatOf(chatItem) : undefined;
                if (recentChat) void deleteRecentChat(recentChat);
            });
        });
        fragment.querySelectorAll('.recentChat .pinChat').forEach((pinButton) => {
            pinButton.addEventListener('click', async (event) => {
                event.stopPropagation();
                const chatItem = pinButton.closest('.recentChat');
                const recentChat = chatItem ? recentChatOf(chatItem) : undefined;
                if (!recentChat) {
                    console.error('Recent chat not found for pinning.');
                    return;
                }
                const currentlyPinned = PinnedChatsManager.isPinned(recentChat);
                PinnedChatsManager.toggle(recentChat, !currentlyPinned);
                await refreshWelcomeScreen({ flashChat: recentChat });
            });
        });
        if (!stillCurrent()) return false;
        const panel = chatElement.querySelector('.welcomePanel');
        const welcome = /** @type {Element} */ (fragment.firstChild);
        if (panel && replace) panel.replaceWith(welcome);
        else chatElement.append(welcome);
        watchChatContent(welcome);
        if (expand) {
            chatElement.querySelectorAll('button.showMoreChats').forEach((button) => {
                if (button instanceof HTMLButtonElement) {
                    button.click();
                }
            });
        }
        return true;
    } catch (error) {
        console.error('Welcome screen error:', error);
        return false;
    }
}

/**
 * @param {RecentChat} recentChat
 * @returns {{ avatar_url: string } | { group_id: string }}
 */
function ownerOf(recentChat) {
    return recentChat.is_group ? { group_id: recentChat.group } : { avatar_url: recentChat.avatar };
}

/**
 * Opens a recent chat: the tab goes to the message its row shows.
 * @param {RecentChat} recentChat
 */
async function openRecentChat(recentChat) {
    try {
        if (!await openChatAt(ownerOf(recentChat), recentChat.node_id)) return;
        if (recentChat.is_group) setActiveGroup(recentChat.group);
        else setActiveCharacter(recentChat.avatar);
        saveSettingsDebounced('active_character', 'active_group');
    } catch (error) {
        console.error('Error opening recent chat:', error);
        toastr.error(t`Failed to open recent chat. See console for details.`);
    }
}

/**
 * Names a recent chat's row: bookmarks its message, or renames its bookmark.
 * @param {RecentChat} recentChat
 */
async function renameRecentChat(recentChat) {
    try {
        const popupText = await renderTemplateAsync('chatRename');
        const newName = await callGenericPopup(popupText, POPUP_TYPE.INPUT, recentChat.label ?? '');
        if (!newName || typeof newName !== 'string' || newName === recentChat.label) {
            return;
        }
        if (!await nameChatListRow(ownerOf(recentChat), recentChat, newName)) {
            toastr.error(t`Failed to rename recent chat. See console for details.`);
            return;
        }
        await refreshWelcomeScreen();
    } catch (error) {
        console.error('Error renaming recent chat:', error);
        toastr.error(t`Failed to rename recent chat. See console for details.`);
    }
}

/**
 * Deletes what only a recent chat's line holds.
 * @param {RecentChat} recentChat
 */
async function deleteRecentChat(recentChat) {
    try {
        const confirm = await callGenericPopup(t`Delete this line? The messages only it holds, from where it splits off, are deleted.`, POPUP_TYPE.CONFIRM);
        if (!confirm) {
            return;
        }
        if (!await deleteChatListRow(ownerOf(recentChat), recentChat)) {
            toastr.error(t`Failed to delete recent chat. See console for details.`);
            return;
        }
        await refreshWelcomeScreen();
    } catch (error) {
        console.error('Error deleting recent chat:', error);
        toastr.error(t`Failed to delete recent chat. See console for details.`);
    }
}

/**
 * Reopens the welcome screen and restores the scroll position.
 * @param {object} param Additional parameters
 * @param {RecentChat} [param.flashChat] Recent chat to flash (if any)
 * @returns {Promise<void>}
 */
async function refreshWelcomeScreen({ flashChat = null } = {}) {
    const chatElement = document.getElementById('chat');
    if (!chatElement) {
        console.error('Chat element not found');
        return;
    }

    const scrollTop = chatElement.scrollTop;
    const scrollHeight = chatElement.scrollHeight;
    const expand = chatElement.querySelectorAll('button.showMoreChats.rotated').length > 0;

    await openWelcomeScreen({ force: true, expand });

    // Restore scroll position or flash specific chat
    if (flashChat) {
        const recentChats = Array.from(chatElement.querySelectorAll('.recentChat'));
        const chatToFlash = recentChats.find(el => {
            const node = el.getAttribute('data-node');
            const group = el.getAttribute('data-group');
            const avatar = el.getAttribute('data-avatar');
            return node === flashChat.node_id &&
                ((flashChat.is_group && group === flashChat.group) || (!flashChat.is_group && avatar === flashChat.avatar));
        });
        if (chatToFlash instanceof HTMLElement) {
            if (!isElementInViewport(chatToFlash)) {
                chatElement.scrollTop = chatToFlash.offsetTop - chatElement.offsetTop - (chatToFlash.clientHeight / 2);
            }
            flashHighlight($(chatToFlash), 1000);
        }
    } else {
        // Restore scroll position
        chatElement.scrollTop = scrollTop + (chatElement.scrollHeight - scrollHeight);
    }
}

/**
 * Opens a popup to configure recent chats settings.
 */
async function openRecentChatsSettingsPopup() {
    const settings = getRecentChatsSettings();

    const MIN_CHATS = 1;
    const MAX_CHATS = 1000;

    /** @type {import('./popup.js').CustomPopupInput} */
    const maxRecentChatsInput = {
        id: 'maxRecentChats',
        type: 'number',
        label: t`Max recent chats`,
        tooltip: t`${MIN_CHATS} - ${MAX_CHATS}`,
        defaultState: String(settings.maxDisplayed),
        min: MIN_CHATS,
        max: MAX_CHATS,
        step: 1,
    };

    /** @type {import('./popup.js').CustomPopupInput} */
    const collapsedRecentChatsInput = {
        id: 'collapsedRecentChats',
        type: 'number',
        label: t`Collapsed recent chats`,
        tooltip: t`${MIN_CHATS} - ${MAX_CHATS}`,
        defaultState: String(settings.collapsedDisplayed),
        min: MIN_CHATS,
        max: MAX_CHATS,
        step: 1,
    };

    await callGenericPopup(t`Recent Chats Settings`, POPUP_TYPE.CONFIRM, null, {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        customInputs: [maxRecentChatsInput, collapsedRecentChatsInput],
        onClose: (popup) => {
            if (!popup.result) {
                return;
            }

            const maxInputValue = popup.inputResults.get(maxRecentChatsInput.id)?.toString() ?? String(DEFAULT_MAX_DISPLAYED);
            const collapsedInputValue = popup.inputResults.get(collapsedRecentChatsInput.id)?.toString() ?? String(DEFAULT_COLLAPSED_DISPLAYED);

            const newMax = clamp(parseInt(maxInputValue) || DEFAULT_MAX_DISPLAYED, maxRecentChatsInput.min, maxRecentChatsInput.max);
            const newCollapsed = clamp(parseInt(collapsedInputValue) || DEFAULT_COLLAPSED_DISPLAYED, collapsedRecentChatsInput.min, newMax);

            saveRecentChatsSettings({ maxDisplayed: newMax, collapsedDisplayed: newCollapsed });
        },
    });

    await refreshWelcomeScreen();
}

/**
 * Gets the list of recent chats from the server.
 * @returns {Promise<RecentChat[]>} List of recent chats
 *
 * @typedef {object} RecentChat
 * @property {string|null} node_id The message its line ends at
 * @property {'at'|'group'|'bookmark'} [kind]
 * @property {string|null} [bookmark] The bookmark naming it
 * @property {string|null} [label] Its bookmark's name
 * @property {string} display_name The label, else the character or group name
 * @property {number} chat_items Number of messages in its line
 * @property {string} mes Last message content
 * @property {string} last_mes Timestamp of the last message
 * @property {string} avatar Avatar URL
 * @property {string} char_thumbnail Thumbnail URL
 * @property {string} char_name Character or group name
 * @property {string} date_short Date in short format
 * @property {string} date_long Date in long format
 * @property {string} group Group ID (if applicable)
 * @property {boolean} is_group Indicates if the chat is a group chat
 * @property {boolean} hidden Chat will be hidden by default
 * @property {boolean} pinned Indicates if the chat is pinned
 * @property {string} [thing] The thing its character's name is drawn by
 * @property {string} [label_thing] The thing its label is drawn by, when the label is a bookmark's
 */
/**
 * @param {{ before?: string | null }} [options]
 * @returns {Promise<RecentChat[]>}
 */
async function getRecentChats({ before = null } = {}) {
    const settings = getRecentChatsSettings();
    const response = await fetch('/api/chats/recent', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ max: settings.maxDisplayed, pinned: PinnedChatsManager.getAll(), paged: true, ...(before === null ? {} : { before }) }),
        cache: 'no-cache',
    });

    if (!response.ok) {
        console.warn('Failed to fetch recent character chats');
        recentChatsNext = null;
        return [];
    }

    const recentChatPage = await response.json();
    recentChatsNext = typeof recentChatPage?.next === 'string' ? recentChatPage.next : null;
    if (recentChatPage?.nameStyles) (before === null ? setNameStyles : addNameStyles)(RECENT_NAME_STYLES, recentChatPage.nameStyles);
    /** @type {RecentChat[]} */
    const data = Array.isArray(recentChatPage?.chats) ? recentChatPage.chats : [];

    if (!Array.isArray(data) || data.length === 0) {
        return [];
    }

    const avatars = [...new Set(data.map(chat => chat.avatar).filter(avatar => typeof avatar === 'string' && avatar !== ''))];
    const groupIds = [...new Set(data.map(chat => chat.group).filter(group => typeof group === 'string' && group !== ''))];
    const [charactersByAvatar, groupsById] = await Promise.all([
        avatars.length === 0 ? new Map() : characterRepository.getMany(avatars).catch((error) => {
            console.error('Could not read the characters of the recent chats:', error);
            return /** @type {Map<string, Character>} */ (new Map());
        }),
        groupIds.length === 0 ? new Map() : getGroupRows(groupIds).catch((error) => {
            console.error('Could not read the groups of the recent chats:', error);
            return /** @type {Map<string, Group>} */ (new Map());
        }),
    ]);
    if (before === null) recentChatGroups.clear();
    for (const [id, group] of groupsById) recentChatGroups.set(id, group);
    const dataWithEntities = data
        .map(chat => ({ chat, character: charactersByAvatar.get(chat.avatar), group: groupsById.get(chat.group) }))
        .filter(t => t.character || t.group)
        .sort((a, b) => {
            const isAPinned = PinnedChatsManager.isPinned(a.chat);
            const isBPinned = PinnedChatsManager.isPinned(b.chat);

            if (isAPinned && !isBPinned) {
                return -1;
            }
            if (!isAPinned && isBPinned) {
                return 1;
            }

            return 0;
        });

    dataWithEntities.forEach(({ chat, character, group }, index) => {
        const chatTimestamp = timestampToMoment(chat.last_mes);
        chat.char_name = character?.name || group?.name || '';
        chat.date_short = chatTimestamp.format('l');
        chat.date_long = chatTimestamp.format('LL LT');
        chat.display_name = chat.label ?? chat.char_name;
        chat.char_thumbnail = character ? characterThumbnail(character) : system_avatar;
        chat.is_group = !!group;
        chat.hidden = before === null && index >= settings.collapsedDisplayed;
        chat.avatar = chat.avatar || '';
        chat.group = chat.group || '';
        chat.pinned = PinnedChatsManager.isPinned(chat);
    });

    return dataWithEntities.map(t => t.chat);
}

export async function openPermanentAssistantChat({ tryCreate = true, created = false } = {}) {
    let character;
    try {
        character = await loadPermanentAssistant();
    } catch (error) {
        console.error('Could not look up the welcome page assistant:', error);
        toastr.error(t`Failed to open permanent assistant chat. See console for details.`);
        return;
    }
    const avatar = character?.avatar ?? getPermanentAssistantAvatar();
    if (!character) {
        if (!tryCreate) {
            console.error(`Character not found for avatar ID: ${avatar}. Cannot create.`);
            return;
        }

        try {
            console.log(`Character not found for avatar ID: ${avatar}. Creating new assistant.`);
            await createPermanentAssistant();
            return openPermanentAssistantChat({ tryCreate: false, created: true });
        } catch (error) {
            console.error('Error creating permanent assistant:', error);
            toastr.error(t`Failed to create ${neutralCharacterName}. See console for details.`);
            return;
        }
    }

    try {
        await selectCharacterByAvatar(avatar);
        if (!created) {
            await doNewChat({ deleteCurrentChat: false });
        }
        console.log(`Opened permanent assistant chat for ${neutralCharacterName}.`);
    } catch (error) {
        console.error('Error opening permanent assistant chat:', error);
        toastr.error(t`Failed to open permanent assistant chat. See console for details.`);
    }
}

async function createPermanentAssistant() {
    if (is_group_generating || is_send_press) {
        throw new Error(t`Cannot create while generating.`);
    }

    const formData = new FormData();
    formData.append('ch_name', neutralCharacterName);
    formData.append('file_name', defaultAssistantAvatar.replace('.png', ''));
    formData.append('creator_notes', t`Automatically created character. Feel free to edit.`);

    try {
        const avatarResponse = await fetch(system_avatar);
        const avatarBlob = await avatarResponse.blob();
        formData.append('avatar', avatarBlob, defaultAssistantAvatar);
    } catch (error) {
        console.warn('Error fetching system avatar. Fallback image will be used.', error);
    }

    const fetchResult = await fetch('/api/characters/create', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
        body: formData,
        cache: 'no-cache',
    });

    if (!fetchResult.ok) {
        throw new Error(t`Creation request did not succeed.`);
    }

    await getCharacters();
}

export async function openPermanentAssistantCard() {
    let character;
    try {
        character = await loadPermanentAssistant();
    } catch (error) {
        console.error('Could not look up the welcome page assistant:', error);
    }
    if (!character) {
        toastr.info(t`Assistant not found. Try sending a chat message.`);
        return;
    }

    await selectCharacterByAvatar(character.avatar);
}

/**
 * Assigns a character as the assistant.
 * @param {string|undefined} avatar The character's avatar
 */
function assignCharacterAsAssistant(avatar) {
    if (avatar === undefined) {
        return;
    }
    /** @type {Character} */
    const character = charactersStore.get(avatar);
    if (!character) {
        return;
    }

    const currentAssistantAvatar = getPermanentAssistantAvatar();
    if (currentAssistantAvatar === character.avatar) {
        if (character.avatar === defaultAssistantAvatar) {
            toastr.info(t`${character.name} is a system assistant. Choose another character.`);
            return;
        }

        toastr.info(t`${character.name} is no longer your assistant.`);
        accountStorage.removeItem(assistantAvatarKey);
        return;
    }

    accountStorage.setItem(assistantAvatarKey, character.avatar);
    printCharactersDebounced();
    toastr.success(t`Set ${character.name} as your assistant.`);
}

export function initWelcomeScreen() {
    PinnedChatsManager.init();

    const events = [event_types.CHAT_CHANGED, event_types.APP_READY];
    for (const event of events) {
        eventSource.makeFirst(event, openWelcomeScreen);
    }

    eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, (target) => {
        if (target !== 'set_as_assistant') {
            return;
        }
        assignCharacterAsAssistant(getCurrentCharacter()?.avatar);
    });

    charactersStore.onChange((change) => {
        if (change.op === 'renamed' && change.oldId === getPermanentAssistantAvatar()) {
            accountStorage.setItem(assistantAvatarKey, change.newId);
        }
    });
}
