import type { ChatPage } from '@st/chats/page';
import type { IconName } from '@st/kit';
import { iconClass } from '@st/kit/host';
import type { Command } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { chatOpening } from './chats.ts';

export type OpenedHow = { from?: string | null; preview?: boolean; new?: boolean };

/** Something one can do with a character, named by its id wherever it is offered. */
export type CharacterAction = {
    readonly id: string;
    readonly label: Text;
    readonly icon: IconName;
    /** `character`: its id. Resolves to the failure, or null. */
    readonly run: (character: string, how?: OpenedHow) => Promise<string | null>;
};

export function characterActions(
    opening: ReturnType<typeof chatOpening>,
    history: (character: string, how?: OpenedHow) => Promise<string | null>,
    remove: (character: string) => Promise<string | null>,
) {
    const all = [
        {
            id: 'character.lastPoint',
            label: text`Go to the last point with this character`,
            icon: 'history',
            run: opening.lastPoint,
        },
        {
            id: 'character.history',
            label: text`Show everything with this character`,
            icon: 'search',
            run: history,
        },
        {
            id: 'character.newChat',
            label: text`Start with this character`,
            icon: 'add',
            run: (character, how) => opening.start([{ character }], how),
        },
        {
            id: 'character.importMessages',
            label: text`Import messages with this character…`,
            icon: 'page',
            run: (character, how) => opening.importMessages({ character }, how),
        },
        {
            id: 'character.delete',
            label: text`Delete this character`,
            icon: 'delete',
            run: remove,
        },
    ] as const satisfies readonly CharacterAction[];
    return {
        all: all as readonly CharacterAction[],
        run(id: (typeof all)[number]['id'], character: string, how?: OpenedHow) {
            return all.find((action) => action.id === id)!.run(character, how);
        },
    };
}

export type CharacterActions = ReturnType<typeof characterActions>;

/** Who the message in use is by, else the only one present. */
export function characterInUse(page: ChatPage | null): string | null {
    if (page === null) return null;
    const present = page.line.present();
    const speaker = page.inUse()?.message?.speaker;
    if (speaker !== undefined && present.some(({ id }) => id === speaker)) return speaker;
    return present.length === 1 ? present[0]!.id : null;
}

/** The actions as commands, on the character `inUse`. */
export function characterCommands(options: {
    actions: CharacterActions;
    inUse: () => string | null;
    failed: (why: string) => void;
    t: (text: Text | string) => string;
}): Command[] {
    const { actions, inUse, failed, t } = options;
    return actions.all.map(({ id, label, icon, run }) => ({
        id,
        label: t(label),
        category: t(text`Character`),
        icon: iconClass(icon),
        when: () => inUse() !== null,
        run: () => {
            const character = inUse();
            if (character === null) return false;
            void run(character).then((failure) => {
                if (failure !== null) failed(failure);
            });
            return true;
        },
    }));
}
