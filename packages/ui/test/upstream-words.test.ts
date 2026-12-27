import { expect, test } from 'vite-plus/test';
import { CHAT_ACTIONS } from '@st/chats/page';
import { textString } from '@st/protocol/text';
import { PAGE_TAGS, SETTINGS, pageIdOf } from '@st/settings/protocol';
import { COMMAND_WORDS, PAGE_WORDS, SETTING_WORDS, upstreamWords } from '../src/upstream-words.ts';

test('the words are of actions, settings pages and settings there are', () => {
    const actions = new Set(CHAT_ACTIONS.map((action) => action.id));
    const ofMessages = Object.keys(COMMAND_WORDS).filter((id) => /^(chat|message)\./u.test(id));
    expect(ofMessages.filter((id) => !actions.has(id))).toEqual([]);
    const pages = new Set(PAGE_TAGS.map(pageIdOf));
    const ofSettings = Object.keys(PAGE_WORDS).filter((page) => page.startsWith('settings-'));
    expect(ofSettings.filter((page) => !pages.has(page))).toEqual([]);
    expect(Object.keys(SETTING_WORDS).filter((name) => !Object.hasOwn(SETTINGS, name))).toEqual([]);
});

test('a page’s words are those of both commands that open it', () => {
    const words = upstreamWords((given) => (typeof given === 'string' ? given : textString(given)));
    expect(words.ofCommand('page.open.worldbuilding')).toEqual(['World Info', 'Lorebooks', '/world']);
    expect(words.ofCommand('page.openNew.worldbuilding')).toEqual(words.ofPage('worldbuilding'));
    expect(words.ofCommand('chat.lorebook')).toEqual(['Lorebook', 'World Info']);
    expect(words.ofCommand('tab.new')).toEqual([]);
});
