import type { Setter } from 'solid-js';
import type { Data } from '@st/protocol/text';
import type { OpenedList } from './Swipes.tsx';

// `title`: the message's speaker, or the character, as old code names them.
export function swipesCompat(setOpenedList: Setter<OpenedList | null>) {
    return {
        openMessage(mesId: number, node: string | null, title: string, at?: number) {
            const target = node === null ? { firstMessage: true as const } : { message: node };
            setOpenedList({ target, mesId, title: title as Data, ...(at === undefined ? {} : { at }) });
        },
        openGreetings(avatar: string, title: string) {
            setOpenedList({ target: { greetings: avatar }, mesId: null, title: title as Data });
        },
        close() {
            setOpenedList(null);
        },
    };
}

export type SwipesCompat = ReturnType<typeof swipesCompat>;
