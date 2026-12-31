import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Where } from '@st/kit';
import { whereOf } from '@st/kit/host';
import type { Command, Commands } from '@st/page/commands';
import type { TabsModel } from './model.ts';

// Named icons on the window's left edge; a bottom bar at narrow widths (`tabs.css`). `ids`: commands to show; ones not
// registered or not available now are skipped. A page's "open" entry is lit while the page is visible, and opens where
// the press asks (`whereOf`: a new tab on middle click or with Ctrl, Cmd or Shift). `end`: commands pinned to the far
// end. `recent`: drawn below the pages, scrolling with them. `collapsed`: only the icons, except at narrow widths.
export function Rail(props: {
    model: TabsModel;
    commands: Commands;
    ids: readonly string[];
    end: readonly string[];
    label: string;
    recent: JSX.Element;
    collapsed: boolean;
    onCollapse: (collapsed: boolean) => void;
    words: { collapse: string; expand: string; short: string };
}) {
    const collapseLabel = () => (props.collapsed ? props.words.expand : props.words.collapse);
    const [version, setVersion] = createSignal(0);
    onCleanup(props.commands.watch(() => setVersion((version) => version + 1)));
    const available = (ids: readonly string[]) => {
        version();
        const all = new Map(props.commands.available().map((command) => [command.id, command]));
        return ids.flatMap((id) => all.get(id) ?? []);
    };
    const pageOf = (command: Command) => (command.id.startsWith(PAGE) ? command.id.slice(PAGE.length) : null);
    const open = (command: Command, where: Where, event: MouseEvent) => {
        const page = pageOf(command);
        if (page !== null) props.model.openPage(page, where);
        else command.run(event);
    };
    const Entry = (entry: { command: Command }) => {
        const page = () => pageOf(entry.command);
        const lit = () => {
            const shown = page();
            return shown !== null && props.model.showsPage(shown);
        };
        return (
            <button
                type="button"
                class={['rail-entry', { active: lit() }]}
                title={entry.command.label}
                aria-pressed={page() === null ? undefined : lit() ? 'true' : 'false'}
                data-command={entry.command.id}
                onClick={(event) => open(entry.command, whereOf(event), event)}
                onAuxClick={(event) => {
                    if (event.button === 1) open(entry.command, 'newTab', event);
                }}
            >
                <span class={['rail-icon fa-solid fa-fw', entry.command.icon ?? 'fa-circle']} aria-hidden="true" />
                <span class="rail-label">{entry.command.label}</span>
            </button>
        );
    };
    return (
        <nav class="rail" aria-label={props.label}>
            <div class="rail-pages">
                <For each={available(props.ids)}>{(command) => <Entry command={command} />}</For>
                {props.recent}
            </div>
            <button
                type="button"
                class="rail-entry rail-collapse"
                title={collapseLabel()}
                aria-label={collapseLabel()}
                aria-expanded={props.collapsed ? 'false' : 'true'}
                onClick={() => props.onCollapse(!props.collapsed)}
            >
                <span
                    class={['rail-icon fa-solid fa-fw', props.collapsed ? 'fa-angles-right' : 'fa-angles-left']}
                    aria-hidden="true"
                />
                <span class="rail-label">{props.words.short}</span>
            </button>
            <Show when={available(props.end).length > 0}>
                <div class="rail-end">
                    <For each={available(props.end)}>{(command) => <Entry command={command} />}</For>
                </div>
            </Show>
        </nav>
    );
}

const PAGE = 'page.open.';
