import { For, Show, onCleanup, onSettled } from 'solid-js';
import type { Accessor } from 'solid-js';
import { useUi } from '@st/page/context';
import { Name } from '@st/page/name';
import { NAME_STYLE_SCOPE_CLASS } from '@st/protocol/name-styles';
import { VIEW } from '../protocol.ts';
import type { Cut, Label, Opener, PanelView, PanelEntry, Where } from '../protocol.ts';

export type OldPage = {
    messageNumber(nodeId: string): number | null;
    openEntryAt(book: string, entry: string): void;
};

export type OpenedPanel = { message: string; anchor?: HTMLElement };

export function Activations(props: { openedPanel: OpenedPanel | null; old: OldPage; onClose: () => void }) {
    const { client } = useUi();
    const view = client.view<PanelView>(VIEW);
    return (
        <Show when={props.openedPanel} keyed>
            {(openedPanel) => <Panel openedPanel={openedPanel} view={view} old={props.old} onClose={props.onClose} />}
        </Show>
    );
}

function Labelled(props: { label: Label }) {
    return (
        <Show when={props.label.thing !== null && props.label} fallback={props.label.text}>
            {(named) => <Name named={named() as Extract<Label, { labelKind: unknown }>} />}
        </Show>
    );
}

const FIELDS: Record<string, string> = {
    personaDescription: "your persona's description",
    characterDescription: "the character's description",
    characterPersonality: "the character's personality",
    characterDepthPrompt: "the character's note",
    scenario: 'the scenario',
    creatorNotes: "the creator's notes",
};

const INJECTS: Record<string, string> = {
    note: "the author's note",
    quiet: 'the instruction for this reply',
};

function Panel(props: {
    openedPanel: OpenedPanel;
    view: Accessor<PanelView | undefined>;
    old: OldPage;
    onClose: () => void;
}) {
    const { client, t } = useUi();
    void client.send('activations.open', { message: props.openedPanel.message });
    onCleanup(() => void client.send('activations.close', {}));

    let panel: HTMLDivElement | undefined;
    onSettled(() => {
        if (!panel) return;
        const position = () => {
            if (!panel) return;
            const anchor = props.openedPanel.anchor;
            const box = anchor?.isConnected === true ? anchor.getBoundingClientRect() : null;
            const left = box?.left ?? (window.innerWidth - panel.offsetWidth) / 2;
            const top = box?.bottom ?? 16;
            panel.style.left = `${Math.max(8, Math.min(left, window.innerWidth - panel.offsetWidth - 8))}px`;
            panel.style.top = `${Math.max(8, Math.min(top + 4, window.innerHeight - panel.offsetHeight - 8))}px`;
        };
        panel.showPopover();
        position();
        const observer = new ResizeObserver(position);
        observer.observe(panel);
        window.addEventListener('resize', position);
        document.addEventListener('scroll', position, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', position);
            document.removeEventListener('scroll', position, true);
        };
    });

    const panelView = () => {
        const live = props.view();
        return live && live.message === props.openedPanel.message ? live : null;
    };

    const where = (matchedIn: Where) => {
        if ('message' in matchedIn) {
            const n = props.old.messageNumber(matchedIn.message);
            return n === null ? t('an earlier message') : t('message #${0}').replace('${0}', String(n));
        }
        if ('field' in matchedIn) return t(FIELDS[matchedIn.field] ?? 'the character card');
        return t(INJECTS[matchedIn.inject] ?? 'an added instruction');
    };

    const reason = (entry: PanelEntry) => {
        switch (entry.reason) {
            case 'always':
                return t('Constant');
            case 'sticky':
                return t('Sticky, from an earlier reply');
            case 'decorator':
                return t('Activated by @@activate in its text');
            case 'key': {
                const found = entry.keys.filter((k) => k.where.length > 0);
                if (found.length === 0) return null;
                return found
                    .map((k) =>
                        t('“${0}” in ${1}').replace('${0}', k.key).replace('${1}', k.where.map(where).join(', ')),
                    )
                    .join('; ');
            }
        }
    };

    const cutReason = (cut: Cut) => {
        switch (cut.reason) {
            case 'budget':
                return t('Budget full');
            case 'chance':
                return t('Failed probability roll');
            case 'group':
                return t('Another entry in its inclusion group was chosen');
        }
    };

    const open = (opener: Opener) => {
        if (opener === null) return;
        props.onClose();
        props.old.openEntryAt(opener.book, opener.entry);
    };

    const Title = (p: { label: Label; open: Opener }) => (
        <Show
            when={p.open !== null}
            fallback={
                <span class="activation-title">
                    <Labelled label={p.label} />
                </span>
            }
        >
            <button type="button" class="activation-title activation-open" onClick={() => open(p.open)}>
                <Labelled label={p.label} />
            </button>
        </Show>
    );

    return (
        <div
            ref={(el) => (panel = el)}
            popover="auto"
            role="region"
            class="activations"
            aria-label={t('Worldbuilding entries used for this reply')}
            onToggle={(event) => {
                if (event.newState === 'closed') props.onClose();
            }}
        >
            <header class="activations-header">
                <h3>{t('Worldbuilding entries used for this reply')}</h3>
                <button
                    type="button"
                    class="menu_button activations-close fa-solid fa-xmark"
                    title={t('Close')}
                    aria-label={t('Close')}
                    onClick={() => props.onClose()}
                />
            </header>
            <Show when={panelView()} fallback={<p class="activations-note">{t('Loading…')}</p>}>
                {(panel) => (
                    <>
                        <Show when={panel().entries.length === 0}>
                            <p class="activations-note">{t('No entries used.')}</p>
                        </Show>
                        <ol class="activations-list">
                            <For each={panel().entries}>
                                {(entry) => (
                                    <li class={`activation ${NAME_STYLE_SCOPE_CLASS}`}>
                                        <div class="activation-head">
                                            <Title label={entry.label} open={entry.open} />
                                            <span class="activation-book">
                                                <Labelled label={entry.world} />
                                            </span>
                                        </div>
                                        <Show when={reason(entry)}>
                                            {(text) => <div class="activation-reason">{text()}</div>}
                                        </Show>
                                        <Show when={entry.via.length > 0}>
                                            <div class="activation-via">
                                                {t('Via')}{' '}
                                                <For each={entry.via.flatMap((i) => panel().entries[i] ?? [])}>
                                                    {(by, i) => (
                                                        <>
                                                            {i() > 0 ? ', ' : ''}
                                                            <Labelled label={by.label} />
                                                        </>
                                                    )}
                                                </For>
                                            </div>
                                        </Show>
                                    </li>
                                )}
                            </For>
                        </ol>
                        <Show when={panel().cut.length > 0}>
                            <h4 class="activations-cut-title">{t('Left out')}</h4>
                            <ol class="activations-list activations-cut">
                                <For each={panel().cut}>
                                    {(cut) => (
                                        <li class={`activation ${NAME_STYLE_SCOPE_CLASS}`}>
                                            <div class="activation-head">
                                                <Title label={cut.label} open={cut.open} />
                                                <span class="activation-book">
                                                    <Labelled label={cut.world} />
                                                </span>
                                            </div>
                                            <div class="activation-reason">{cutReason(cut)}</div>
                                        </li>
                                    )}
                                </For>
                            </ol>
                        </Show>
                    </>
                )}
            </Show>
        </div>
    );
}
