import { For, Show, createEffect, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { PageWindow } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import type { Tab } from '../protocol.ts';
import type { PageOpener } from './compat.ts';

// The bodies of the window's page tabs, each drawn in its tab's session and put in `slot`, its group's body. A body
// is drawn once for its tab and moved, not drawn again, when the tab goes to another group, so it keeps its views;
// a hidden tab's body stays drawn too. A closed tab's session is released.
export function PageTabs(props: {
    tabs: () => readonly Tab[];
    pages: Record<string, () => JSX.Element>;
    window: PageWindow;
    openPage: PageOpener;
    slot: (tab: Tab) => HTMLElement | undefined;
    visible: (tab: Tab) => boolean;
    // Typing in the tab's body: a preview tab becomes permanent.
    typed: (tab: Tab) => void;
}) {
    const pageTabs = () =>
        props.tabs().filter((tab): tab is Tab & { session: string } => tab.kind === 'page' && tab.session !== null);
    return (
        <For each={pageTabs()}>
            {(tab) => {
                const { id, session, page } = tab;
                onCleanup(() => props.window.release(session));
                const body = (
                    <div
                        class="page-tab"
                        data-page={page}
                        data-tab={id}
                        hidden={!props.visible(tab)}
                        onInput={() => props.typed(tab)}
                    >
                        <Show when={props.pages[page ?? '']}>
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
