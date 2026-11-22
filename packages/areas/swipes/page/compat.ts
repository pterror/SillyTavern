import type { Setter } from 'solid-js';
import type { OpenedList } from './Swipes.tsx';

export function swipesCompat(setOpenedList: Setter<OpenedList | null>) {
    return {
        openMessage(mesId: number, node: string | null, title: string, at?: number) {
            const target = node === null ? { firstMessage: true as const } : { message: node };
            setOpenedList({ target, mesId, title, ...(at === undefined ? {} : { at }) });
        },
        openGreetings(avatar: string, title: string) {
            setOpenedList({ target: { greetings: avatar }, mesId: null, title });
        },
        close() {
            setOpenedList(null);
        },
    };
}

export type SwipesCompat = ReturnType<typeof swipesCompat>;
