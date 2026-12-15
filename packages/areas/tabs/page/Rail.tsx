import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { Command, Commands } from '@st/page/commands';
import type { TabsModel } from './model.ts';

// The rail: a strip of icons along the window's left edge, a bar along its bottom at narrow widths (`tabs.css`). Each
// entry runs a command (`ids`, by id; those not registered, or not applying now, are left out): a page's "open",
// lit while the page is in sight, opens it in a new tab with a middle click or Ctrl, Cmd or Shift held. `end`: the
// entries at its far end.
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
