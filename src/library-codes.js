// Persisted in every library row; the engine's own (engine/src/store/library.rs, books.rs) are among them.
export const TYPE = Object.freeze({
    character: 0, history: 1, tag: 2, book: 3, entry: 4, place: 5, viewList: 7, view: 8, condition: 9, range: 10,
    user: 11, samplerPreset: 12, template: 13, chatPrompt: 14, chatPromptOrder: 15, biasList: 16, biasEntry: 17,
    connection: 18, connectionProfile: 19, proxy: 20, theme: 22,
    regexScript: 25, dataBankFile: 28, modelTemplateBinding: 29, bookmarkSettings: 30,
    movingUiPreset: 31, serverHistory: 32, movingUiLayout: 33, device: 34, background: 35, personaImage: 36,
    userImage: 37, tabView: 38, nameStyle: 39, tabUse: 40, accountImage: 41, pin: 42, window: 43,
    tabState: 44, preset: 45, promptSettings: 46, messageEdits: 47,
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

/** An entry's `comment` (ENTRY_KEYS in world-info-engine.js). */
export const ENTRY_TITLE_FIELD = 103;

// Character/persona field written only by name-style actions; every other write preserves it.
export const NAME_STYLE_FIELD = '\u0001nameStyle';

// Character fields written only by `LibraryTags`; card writes preserve them and cards never carry them. They may name
// tags merged away since, which reads resolve to the merge target (`LibraryTags.tagState`).
// TAG_USES_FIELD, JSON `{ [tag key]: boolean }`: whether the character's use of that tag is public, for each use switched
// away from its tag's default (`personal` on the tag; absent is public).
export const TAG_USES_FIELD = '\u0001tagUses';
// TAG_ORDER_FIELD, JSON `[tag key]`: the character's tags in the order they were assigned (export writes this order).
// A carried tag it doesn't list comes after those it does.
export const TAG_ORDER_FIELD = '\u0001tagOrder';

export const TAG_KEY_PREFIX = 'tag:';

export const STATEMENT_PREFIX = 'stmt:';

/** Prefix of per-bookmark `Statement[]` fields (`${BOOKMARK_FIELD}<bookmark id>`) on a history's bookmark settings. */
export const BOOKMARK_FIELD = `${STATEMENT_PREFIX}settings:`;

// Character field: which of the lists it is in, JSON array of `LISTS` values. Without it, in Characters.
export const LISTS_FIELD = '\u0001lists';
export const LISTS = Object.freeze({ characters: 'characters', personas: 'personas' });

/**
 * Whether a character's `field` is the app's own: card writes preserve it and cards never carry it.
 * @param {number | string} field
 */
export const isOwnField = field => typeof field === 'string'
    && (field.startsWith(STATEMENT_PREFIX) || [NAME_STYLE_FIELD, TAG_USES_FIELD, TAG_ORDER_FIELD, LISTS_FIELD].includes(field));

// History field, text: the image the user gave it, as the `TYPE.userImage` key of a file under `user/images`.
export const HISTORY_PICTURE_FIELD = 50;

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
