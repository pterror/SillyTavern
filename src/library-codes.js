// Stored in every library row; stores may still hold rows of a retired code (23, 24, 26, 27), so codes are never reused.
export const TYPE = Object.freeze({
    character: 0, group: 1, tag: 2, book: 3, ownedBook: 4, entry: 5, tree: 6, viewList: 7, view: 8, condition: 9, range: 10,
    user: 11, samplerPreset: 12, template: 13, chatPrompt: 14, chatPromptOrder: 15, biasList: 16, biasEntry: 17,
    connection: 18, connectionProfile: 19, proxy: 20, persona: 21, theme: 22,
    regexScript: 25, dataBankFile: 28, modelTemplateBinding: 29, bookmarkSettings: 30,
    movingUiPreset: 31, serverHistory: 32, movingUiLayout: 33, device: 34, background: 35, personaImage: 36,
    userImage: 37, tabView: 38, nameStyle: 39, tabUse: 40, accountImage: 41, pin: 42, window: 43,
    tabState: 44, preset: 45,
});

export const HASH = Object.freeze({ identity: 0, content: 1, avatarIdentity: 3, animated: 4 });

export const FIELD = Object.freeze({
    name: 1,
    creator: 2,
    character_version: 3,
    world: 4,
    create_date: 5,
    description: 10,
    personality: 11,
    scenario: 12,
    first_mes: 13,
    mes_example: 14,
    creator_notes: 15,
    system_prompt: 16,
    post_history_instructions: 17,
    nickname: 18,
    creation_date: 19,
    modification_date: 20,
    first_mes_item: 21,
    greeting_next_item: 22,
    greeting_default_epoch: 23,
    greeting_written: 24,
    allow_global_styles: 30,
    folder_type: 40,
    defined: 41,
});

// On a character or a persona, written only by the looks' own actions and kept by every other write.
export const NAME_STYLE_FIELD = '\u0001nameStyle';

export const TAG_KEY_PREFIX = 'tag:';

export const STATEMENT_PREFIX = 'stmt:';

// Chats may still hold the retired `setting:` (CHAT_SETTING) and `bundle:` (CHAT_BUNDLE) keys, which no reader takes as
// metadata.
export const CHAT_SETTING = 'setting:';
export const CHAT_BUNDLE = 'bundle:';
// The chat state key holding the statements made at a chat's root (`Statement[]`, in the order they are read). A
// message's own are at `chatStatementsAt(message)`, which the state at it and under it holds; a chat's statements at a
// message are each message's on its path, nearest first, then the root's.
export const CHAT_STATEMENTS = `${STATEMENT_PREFIX}settings`;

/**
 * The chat state key holding a message's own statements.
 * @param {bigint} message the stored message's id
 */
export const chatStatementsAt = message => `${CHAT_STATEMENTS}:${message}`;

/**
 * @param {string} name
 */
export const convertedFileKey = name => `converted.characters.${name}`;

export const KEPT_ITEMIZATION_FILES = 'itemized prompts.kept';

export const NAME_HISTORY = 3;

/**
 * @param {{ until: number, name: string }} entry
 */
export const renameItem = entry => `${entry.until} ${entry.name}`;

/**
 * @param {string[] | undefined} items
 * @returns {{ until: number, name: string }[]}
 */
export const renamesOf = items => (items ?? []).map(text => {
    const space = text.indexOf(' ');
    return { until: Number(text.slice(0, space)), name: text.slice(space + 1) };
});
