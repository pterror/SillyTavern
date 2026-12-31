import { Show, createContext, createEffect, createSignal, useContext } from 'solid-js';
import type { JSX } from '@solidjs/web';

/** In a tab narrower than this (px) nothing is shown beside its content. */
const ROOM = 800;

type Shown = { key: string; draw: () => JSX.Element };
export type Beside = {
    /** Shows what `key` names, or puts it away if it is shown. Does nothing and answers false where there is no room. */
    toggle: (shown: Shown) => boolean;
    close: () => void;
};

const BesideContext = createContext<Beside>();

/** What the tab shows beside its content, one thing at a time. */
export const useBeside = (): Beside => useContext(BesideContext);

/** A tab's content, and what is shown beside it in the space at its left, which the content makes way for. */
export function WithBeside(props: { children: JSX.Element }) {
    const [shown, setShown] = createSignal<Shown | null>(null);
    let mark: HTMLElement | undefined;
    const tab = () => mark?.closest<HTMLElement>('.page-tab');
    const hasRoom = () => (tab()?.clientWidth ?? 0) >= ROOM;
    const beside: Beside = {
        toggle(next) {
            if (!hasRoom()) return false;
            setShown((now) => (now?.key === next.key ? null : next));
            return true;
        },
        close: () => void setShown(null),
    };
    createEffect(shown, (now) => {
        const element = tab();
        if (now === null || !element) return;
        const observer = new ResizeObserver(() => {
            if (!hasRoom()) beside.close();
        });
        observer.observe(element);
        return () => observer.disconnect();
    });
    return (
        <BesideContext value={beside}>
            <span
                ref={(element) => {
                    mark = element;
                }}
                hidden
            />
            <Show when={shown()} keyed>
                {(now) => <aside class="tab-beside">{now.draw()}</aside>}
            </Show>
            {props.children}
        </BesideContext>
    );
}
