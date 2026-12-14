import { For, Show, createSignal } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { HOME, VIEW } from '../protocol.ts';
import type { ListView, Tab } from '../protocol.ts';

export type OldPage = {
    // Whether the tab can close now: the old page says why not itself.
    mayClose(tab: Tab): boolean;
    failed(message: string): void;
};

export function TabStrip(props: { old: OldPage }) {
    const { t } = useUi();
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);
    const [dragged, setDragged] = createSignal<string | null>(null);

    const act = async (type: string, payload: unknown) => {
        const result = await client.send(type, payload);
        if (!result.ok) props.old.failed(result.error);
    };
    const title = (tab: Tab) => (tab.kind === 'home' ? t('Home') : (tab.title?.name ?? t('New chat')));
    const close = (tab: Tab) => {
        if (props.old.mayClose(tab)) void act('tabs.close', { id: tab.id });
    };

    return (
        <Show when={view()}>
            {(list) => (
                <div class="tab-strip" role="tablist" aria-label={t('Tabs')}>
                    <For each={list().tabs}>
                        {(tab, index) => (
                            <div
                                role="tab"
                                class={['tab-strip-tab', { active: tab.id === list().active, home: tab.id === HOME }]}
                                aria-selected={tab.id === list().active ? 'true' : 'false'}
                                tabindex={tab.id === list().active ? '0' : '-1'}
                                title={title(tab)}
                                data-tab={tab.id}
                                draggable={tab.id === HOME ? 'false' : 'true'}
                                onClick={() => {
                                    if (tab.id !== list().active) void act('tabs.activate', { id: tab.id });
                                }}
                                onAuxClick={(event) => {
                                    if (event.button === 1 && tab.id !== HOME) close(tab);
                                }}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                        event.preventDefault();
                                        void act('tabs.activate', { id: tab.id });
                                    }
                                }}
                                onDragStart={(event) => {
                                    setDragged(tab.id);
                                    event.dataTransfer?.setData('text/plain', tab.id);
                                }}
                                onDragEnd={() => setDragged(null)}
                                onDragOver={(event) => {
                                    if (dragged() !== null && tab.id !== HOME) event.preventDefault();
                                }}
                                onDrop={(event) => {
                                    const id = dragged();
                                    setDragged(null);
                                    if (id === null || id === tab.id || tab.id === HOME) return;
                                    event.preventDefault();
                                    void act('tabs.move', { id, to: index() });
                                }}
                            >
                                <i
                                    class={[
                                        'tab-strip-icon fa-solid',
                                        { 'fa-house': tab.kind === 'home', 'fa-comments': tab.kind !== 'home' },
                                    ]}
                                    aria-hidden="true"
                                />
                                <span class="tab-strip-title">{title(tab)}</span>
                                <Show when={tab.id !== HOME}>
                                    <button
                                        type="button"
                                        class="tab-strip-close fa-solid fa-xmark"
                                        title={t('Close tab')}
                                        aria-label={t('Close tab')}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            close(tab);
                                        }}
                                    />
                                </Show>
                            </div>
                        )}
                    </For>
                </div>
            )}
        </Show>
    );
}
