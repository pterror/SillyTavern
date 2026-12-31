import { For, Show, createEffect, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Client, PageWindow } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import type { Tab } from '../protocol.ts';
import type { PageOpener } from './compat.ts';
import { keepHiddenOutOfReach, setShown } from './out-of-reach.ts';

// Bodies of page and chat tabs, each rendered in its tab's session and appended to `slot(tab)`, its group's body. A
// body renders once and is moved, not re-rendered, when its tab changes group, so it keeps its views; hidden bodies
// stay mounted. Closing a tab releases its session.
export function PageTabs(props: {
    tabs: () => readonly Tab[];
    pages: Record<string, () => JSX.Element>;
    chat: () => JSX.Element;
    window: PageWindow;
    openPage: PageOpener;
    slot: (tab: Tab) => HTMLElement | undefined;
    visible: (tab: Tab) => boolean;
    // Input in the tab's body; makes a preview tab permanent.
    typed: (tab: Tab) => void;
    // Called once with each tab's element, in the tab's owner.
    drawn?: ((element: HTMLElement, client: Client) => void) | undefined;
}) {
    keepHiddenOutOfReach(document);
    const drawnTabs = () => props.tabs().filter((tab): tab is Tab & { session: string } => tab.session !== null);
    return (
        <For each={drawnTabs()}>
            {(tab) => {
                const { id, session, page } = tab;
                onCleanup(() => props.window.release(session));
                const body = (
                    <div
                        class="page-tab"
                        data-page={tab.kind === 'chat' ? 'chat' : page}
                        data-tab={id}
                        onInput={() => props.typed(tab)}
                    >
                        <Show when={tab.kind === 'chat' ? props.chat : props.pages[page ?? '']}>
                            {(draw) => (
                                <TabProvider
                                    value={{
                                        id,
                                        session: () => session,
                                        client: props.window.client(session),
                                        active: () => props.visible(tab),
                                        openPage: (opened, how) => props.openPage(opened, id, how),
                                    }}
                                >
                                    {draw()()}
                                </TabProvider>
                            )}
                        </Show>
                    </div>
                ) as HTMLElement;
                untrack(() => props.drawn)?.(body, props.window.client(session));
                createEffect(
                    () => props.visible(tab),
                    (isShown) => setShown(body, isShown),
                );
                createEffect(
                    () => props.slot(tab),
                    (slot) => {
                        if (slot) slot.append(body);
                        else body.remove();
                    },
                );
                onCleanup(() => body.remove());
                return null;
            }}
        </For>
    );
}
