import { PAGE as CHARACTER_EDITOR_PAGE, characterOfSubject } from '@st/character-editor/protocol';
import { iconClass } from '@st/kit/host';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { TabAction } from '@st/tabs/page';
import type { Tab } from '@st/tabs/protocol';
import type { CharacterActions } from './character-actions.ts';

const OFFERED: ReadonlySet<string> = new Set(['character.lastPoint', 'character.history', 'states.begin']);

/** What can be done with whoever a tab shows: those in its messages, or the character it edits. */
export function shownActions(options: {
    characters: CharacterActions;
    edit: (character: string) => Promise<string | null>;
    failed: (why: string) => void;
    t: (text: Text) => string;
}) {
    const { characters, edit, failed, t } = options;
    const action = (name: string, label: Text, icon: string, run: () => Promise<string | null>): TabAction => ({
        name,
        label: t(label),
        icon,
        run: () =>
            void run().then((failure) => {
                if (failure !== null) failed(failure);
            }),
    });
    const withThem = (tab: Tab, ids: readonly string[]) =>
        characters.all
            .filter(({ id, several }) => OFFERED.has(id) && (several || ids.length === 1))
            .map(({ id, label, icon, run }) => action(id, label, iconClass(icon), () => run(ids, { from: tab.id })));
    return (tab: Tab): readonly TabAction[] => {
        if (tab.page === CHARACTER_EDITOR_PAGE.id) {
            const edited = characterOfSubject(tab.subjectKey ?? '');
            return edited === null ? [] : withThem(tab, [edited]);
        }
        const people = tab.title?.people ?? [];
        if (people.length === 0) return [];
        return [
            ...people.map(({ id, name }) =>
                action(`edit.${id}`, text`Edit ${name}`, iconClass('edit'), () => edit(id)),
            ),
            ...withThem(
                tab,
                people.map(({ id }) => id),
            ),
        ];
    };
}
