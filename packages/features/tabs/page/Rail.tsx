import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { Command, Commands } from '@st/page/commands';
import type { TabsModel } from './model.ts';

// Icon strip on the window's left edge; a bottom bar at narrow widths (`tabs.css`). `ids`: commands to show; ones not
// registered or not available now are skipped. A page's "open" entry is lit while the page is visible, and opens a new
// tab on middle click or with Ctrl, Cmd or Shift. `end`: commands pinned to the far end.
export function Rail(props: {
    model: TabsModel;
    commands: Commands;
    ids: readonly string[];
    end: readonly string[];
    label: string;
}) {
    const [version, setVersion] = createSignal(0);
    onCleanup(props.commands.watch(() => setVersion((version) => version + 1)));
    const available = (ids: readonly string[]) => {
        version();
        const all = new Map(props.commands.available().map((command) => [command.id, command]));
        return ids.flatMap((id) => all.get(id) ?? []);
    };
    const pageOf = (command: Command) => (command.id.startsWith(PAGE) ? command.id.slice(PAGE.length) : null);
    const run = (command: Command, event: MouseEvent) => {
        const page = pageOf(command);
        const separate = event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey;
        if (page !== null && separate) props.model.openPage(page, true);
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
                class={['rail-entry fa-solid fa-fw', entry.command.icon ?? 'fa-circle', { active: lit() }]}
                title={entry.command.label}
                aria-label={entry.command.label}
                aria-pressed={page() === null ? undefined : lit() ? 'true' : 'false'}
                data-command={entry.command.id}
                onClick={(event) => run(entry.command, event)}
                onAuxClick={(event) => {
                    if (event.button === 1) run(entry.command, event);
                }}
            />
        );
    };
    return (
        <nav class="rail" aria-label={props.label}>
            <For each={available(props.ids)}>{(command) => <Entry command={command} />}</For>
            <Show when={available(props.end).length > 0}>
                <div class="rail-end">
                    <For each={available(props.end)}>{(command) => <Entry command={command} />}</For>
                </div>
            </Show>
        </nav>
    );
}

const PAGE = 'page.open.';
