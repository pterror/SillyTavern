import { For, Show, createEffect, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { PageWindow } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import type { Tab } from '../protocol.ts';
import type { PageOpener } from './compat.ts';

// Page tab bodies, each rendered in its tab's session and appended to `slot(tab)`, its group's body. A body renders
// once and is moved, not re-rendered, when its tab changes group, so it keeps its views; hidden bodies stay mounted.
// Closing a tab releases its session.
export function PageTabs(props: {
    tabs: () => readonly Tab[];
    pages: Record<string, () => JSX.Element>;
    window: PageWindow;
    openPage: PageOpener;
    slot: (tab: Tab) => HTMLElement | undefined;
    visible: (tab: Tab) => boolean;
    // Input in the tab's body; makes a preview tab permanent.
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
                // Solid clones elements out of its templates' inert document, and a restored tab's body is drawn
                // before its group is, so without this its widgets would start there: interact's platform keeps the
                // document its element had on starting, and reads focus and hit tests from it.
                document.adoptNode(body);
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
