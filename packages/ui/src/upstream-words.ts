import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

// The palette's built-in aliases: what upstream calls a thing that has another name here (`docs/design/ui-words.md`),
// and upstream's slash command for it where the action doesn't state one itself (a messages action does, in
// `commands`). A slash command is written with its slash, and isn't translated.

type Words = Readonly<Record<string, readonly (Text | string)[]>>;

/** By command id. */
export const COMMAND_WORDS: Words = {
    'chat.regenerate': [text`Reroll`],
    'chat.stop': [text`Abort request`],
    'chat.impersonate': [text`Impersonate`],
    'chat.new': [text`Start new chat`],
    'chat.notes': [text`Author's Note`],
    'message.notes': [text`Author's Note`],
    'chat.lorebook': [text`Lorebook`, text`World Info`],
    'message.lorebook': [text`Lorebook`, text`World Info`],
    'chat.attach': [text`Attach a File`],
    'message.attach': [text`Attach a File`],
    'message.bookmark': [text`Checkpoint`, text`Create checkpoint`],
    'message.hide': [text`Hide`],
    'message.unhide': [text`Unhide`],
    'message.prompt': [text`Prompt Itemization`],
    'states.begin': [text`Start new chat`],
    'character.history': [
        text`Manage chat files`,
        text`Chat history`,
        '/chat-manager',
        '/chat-history',
        '/manage-chats',
    ],
    'character.importMessages': [text`Import chat`],
    'messages.import': [text`Import chat`],
    'keys.show': [text`Hotkeys`],
    'help.open': ['/help', '/?'],
    'connection.refresh': [text`Connect`],
};

/** By page id; for the commands that open the page, and for each setting on a settings page. */
export const PAGE_WORDS: Words = {
    worldbuilding: [text`World Info`, text`Lorebooks`, '/world'],
    'settings-lorebooks': [text`World Info`, text`Lorebooks`],
    'settings-chat': [text`Chat`],
    'settings-connection': [text`API Connections`, '/api'],
    'settings-response': [text`AI Response Configuration`, text`Parameters`, text`Samplers`],
    'settings-prompts': [text`Prompt Manager`],
    'settings-formatting': [text`AI Response Formatting`, text`Advanced Formatting`],
    'settings-appearance': [text`User Settings`, text`UI Theme`],
    'settings-characters': [text`Character Management`],
    'settings-personas': [text`Persona Management`],
    characters: [text`Character Management`],
    personas: [text`Persona Management`],
    recentHistory: [text`Recent Chats`],
    keys: [text`Hotkeys`],
    backups: [text`Account`, text`Settings Snapshots`, text`Download Backup`],
    help: ['/help', '/?'],
};

/** By setting name; upstream's label where the label here is another. */
export const SETTING_WORDS: Words = {
    'chat/new_group_chat_prompt': [text`New Group Chat`],
    'context/chat_start': [text`Chat Start`],
    'theme/chat_tint_color': [text`Chat Background`],
    'theme/chat_width_max': [text`Chat Width`],
};

const NONE: readonly string[] = [];
const PAGE_COMMANDS = ['page.open.', 'page.openNew.'];

/** The aliases of the command of that id, in the user's language. */
export function upstreamWords(t: (text: Text | string) => string): {
    ofCommand: (id: string) => readonly string[];
    ofPage: (page: string) => readonly string[];
    ofSetting: (name: string) => readonly string[];
} {
    const from = (words: Words, key: string) => (Object.hasOwn(words, key) ? words[key]!.map((word) => t(word)) : NONE);
    const ofPage = (page: string) => from(PAGE_WORDS, page);
    return {
        ofCommand(id) {
            const opens = PAGE_COMMANDS.find((prefix) => id.startsWith(prefix));
            return opens === undefined ? from(COMMAND_WORDS, id) : ofPage(id.slice(opens.length));
        },
        ofPage,
        ofSetting: (name) => from(SETTING_WORDS, name),
    };
}
