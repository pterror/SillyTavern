import { For, Show, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { PageWindow } from '@st/page/client';
import { TabProvider, useTab } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { ListView, Tab } from '../protocol.ts';
import type { PageOpener } from './compat.ts';

// The bodies of the window's page tabs, each drawn in its tab's session. A hidden tab's body stays drawn, so it keeps
// its views and shows them again at once; a closed tab's session is released.
export function PageTabs(props: {
    pages: Record<string, () => JSX.Element>;
    window: PageWindow;
    openPage: PageOpener;
}) {
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);
    const pageTabs = () =>
        view()?.tabs.filter((tab): tab is Tab & { session: string } => tab.kind === 'page' && tab.session !== null) ??
        [];
    return (
        <For each={pageTabs()}>
            {(tab) => {
                const { id, session, page } = tab;
                const active = () => view()?.active === id;
                onCleanup(() => props.window.release(session));
                return (
                    <Show when={props.pages[page ?? '']}>
                        {(draw) => (
                            <div class="page-tab" data-page={page} hidden={!active()}>
                                <TabProvider
                                    value={{
                                        id,
                                        session: () => session,
                                        client: props.window.client(session),
                                        active,
                                        openPage: (opened) => props.openPage(opened, id),
                                    }}
                                >
                                    {draw()()}
                                </TabProvider>
                            </div>
                        )}
                    </Show>
                );
            }}
        </For>
    );
}
