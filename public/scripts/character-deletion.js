import { eventSource, event_types } from './events.js';
import { accountStorage } from './util/AccountStorage.js';
import { charactersStore } from './character-store.js';
import { getCharacters } from './character-list.js';
import { getRequestHeaders } from './request-headers.js';
import { removeCharacterFromUI } from '../script.js';

/** @type {import('/ui/entry.js').StartOptions['characterDeletion']} */
export const characterDeletionOldPage = {
    async describe(ids) {
        const response = await fetch('/api/characters/batch', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ids }) });
        if (!response.ok) return [];
        return (await response.json()).map((/** @type {{ item: any }} */ { item }) => item);
    },
    async gone(characters) {
        const removed = characters.map(character => ({ avatar: character.avatar, entity: charactersStore.get(character.avatar) ?? character }));
        for (const { avatar, entity } of removed) {
            accountStorage.removeItem(`mediaWarningShown:${avatar}`);
            await eventSource.emit(event_types.CHARACTER_DELETED, { character: entity });
        }
        await removeCharacterFromUI(removed);
    },
    back: () => getCharacters({ silent: true }),
};
