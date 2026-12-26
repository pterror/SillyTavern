import type { Setter } from 'solid-js';
import type { Data } from '@st/protocol/text';
import type { OpenedList } from './Swipes.tsx';

// `title`: the character, as old code names it.
export function swipesCompat(setOpenedList: Setter<OpenedList | null>) {
    return {
        openGreetings(avatar: string, title: string) {
            setOpenedList({ target: { greetings: avatar }, mesId: null, title: title as Data });
        },
        close() {
            setOpenedList(null);
        },
    };
}

export type SwipesCompat = ReturnType<typeof swipesCompat>;
