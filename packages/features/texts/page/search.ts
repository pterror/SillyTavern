import { getSearchQuery, search, searchKeymap } from '@codemirror/search';
import { StateEffect, StateField } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { keymap, showPanel } from '@codemirror/view';
import type { EditorView, Panel } from '@codemirror/view';
import type { Client } from '@st/page/client';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { createEffect, createRoot } from 'solid-js';
import { PRESETS_VIEW } from '../protocol.ts';
import type { Preset, PresetsView } from '../protocol.ts';
import { cleanups } from './presets.ts';
import type { CleanupContext } from './presets.ts';

type Run = (text: string) => string;

export type SearchOptions = {
    t: (text: Text) => string;
    client: Client;
    context: () => CleanupContext;
    /** The keys that open find and replace, as shown. */
    findKeys: () => string | undefined;
};

/** The one change that makes `after` of `before`; null when they are the same. */
export function changeBetween(before: string, after: string): { from: number; to: number; insert: string } | null {
    if (before === after) return null;
    const shorter = Math.min(before.length, after.length);
    let from = 0;
    while (from < shorter && before[from] === after[from]) from++;
    let same = 0;
    while (same < shorter - from && before[before.length - 1 - same] === after[after.length - 1 - same]) same++;
    return { from, to: before.length - same, insert: after.slice(from, after.length - same) };
}

const replacing =
    ({ find, flags, replace }: Preset): Run =>
    (source) =>
        source.replace(new RegExp(find, flags.includes('g') ? flags : `${flags}g`), replace);

/** Whether that changed anything. */
function apply(view: EditorView, runs: readonly Run[]): boolean {
    const before = view.state.doc.toString();
    const change = changeBetween(
        before,
        runs.reduce((now, run) => run(now), before),
    );
    if (change === null) return false;
    view.dispatch({ changes: change, userEvent: 'input.replace', scrollIntoView: true });
    return true;
}

const data = (value: unknown): Data => String(value) as Data;

function presetsPanel(view: EditorView, close: () => void, options: SearchOptions): Panel {
    const { t, client, context, findKeys } = options;
    const own = cleanups(t);
    const shown = client.view<PresetsView>(PRESETS_VIEW);
    let stored: PresetsView = { presets: [], lists: [] };
    /** In the order they were ticked, which is that of the list made of them. */
    const ticked: string[] = [];

    const element = (tag: string, className: string, ...children: (Node | string)[]): HTMLElement => {
        const made = document.createElement(tag);
        made.className = className;
        made.append(...children);
        return made;
    };
    const status = element('div', 'live-presets-status');
    status.role = 'status';
    const body = element('div', 'live-presets-body');
    const dom = element('div', 'live-presets', body, status);
    const say = (what: Text) => {
        status.textContent = t(what);
    };

    const runOf = (id: string): Run | null => {
        const cleanup = own.find((each) => each.id === id);
        if (cleanup !== undefined) return (source) => cleanup.run(source, context());
        const preset = stored.presets.find((each) => each.id === id);
        return preset === undefined ? null : replacing(preset);
    };
    const run = (name: string, ids: readonly string[]) => {
        try {
            const isChanged = apply(
                view,
                ids.flatMap((id) => runOf(id) ?? []),
            );
            say(isChanged ? text`${data(name)}: done.` : text`${data(name)}: nothing to change.`);
        } catch (error) {
            say(text`${data(name)} could not run: ${data((error as Error).message)}`);
        }
    };

    const button = (label: Text, act: () => void, className = ''): HTMLButtonElement => {
        const made = document.createElement('button');
        made.type = 'button';
        made.className = `menu_button live-presets-button ${className}`;
        made.textContent = t(label);
        made.addEventListener('mousedown', (event) => {
            event.preventDefault();
        });
        made.addEventListener('click', act);
        return made;
    };
    const send = async (type: string, payload: object): Promise<boolean> => {
        const answer = await client.send(type, payload);
        if (!answer.ok) say(text`${data(answer.error)}`);
        return answer.ok;
    };

    const tick = (id: string): HTMLInputElement => {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.className = 'live-presets-tick';
        box.title = t(text`Include in a new list`);
        box.checked = ticked.includes(id);
        box.addEventListener('change', () => {
            const at = ticked.indexOf(id);
            if (box.checked && at === -1) ticked.push(id);
            if (!box.checked && at !== -1) ticked.splice(at, 1);
        });
        return box;
    };
    const row = (name: string, ...controls: HTMLElement[]) =>
        element('div', 'live-presets-row', element('span', 'live-presets-name', name), ...controls);
    const heading = (what: string) => element('div', 'live-presets-heading', what);

    const nameField = (label: Text, className = ''): HTMLInputElement => {
        const made = document.createElement('input');
        made.type = 'text';
        made.className = `text_pole live-presets-new-name ${className}`;
        made.placeholder = t(label);
        made.ariaLabel = t(label);
        return made;
    };
    const presetName = nameField(text`Name for the current search`);
    const listName = nameField(text`Name for a list of the ticked presets`, 'live-presets-new-list');

    const savePreset = async () => {
        const query = getSearchQuery(view.state);
        if (query.search === '') {
            const keys = findKeys();
            say(
                keys === undefined
                    ? text`Open find and replace and type what to find first.`
                    : text`Open find and replace (${data(keys)}) and type what to find first.`,
            );
            return;
        }
        const name = presetName.value.trim();
        if (name === '') {
            say(text`Give the preset a name first.`);
            presetName.focus();
            return;
        }
        const find = query.regexp ? query.search : query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const flags = query.caseSensitive ? 'g' : 'gi';
        if (!(await send('texts.savePreset', { name, find, flags, replace: query.replace }))) return;
        presetName.value = '';
        say(text`Saved “${data(name)}”.`);
    };
    const saveList = async () => {
        const name = listName.value.trim();
        if (name === '' || ticked.length === 0) {
            say(text`Tick the presets for the list, in the order they should run, and give it a name.`);
            return;
        }
        if (!(await send('texts.saveList', { name, presetIds: [...ticked] }))) return;
        ticked.length = 0;
        listName.value = '';
        draw();
        say(text`Saved “${data(name)}”.`);
    };
    const actionRows = [
        element(
            'div',
            'live-presets-actions',
            presetName,
            button(text`Save the current search as a preset`, () => void savePreset()),
        ),
        element(
            'div',
            'live-presets-actions',
            listName,
            button(text`Save the ticked presets as a list`, () => void saveList()),
            button(text`Close`, close),
        ),
    ];
    const rows = element('div', 'live-presets-rows');
    body.append(rows, ...actionRows);

    const draw = () => {
        const { presets, lists } = stored;
        const groups = [...new Set(own.map(({ group }) => group))];
        const removal = (type: string, id: string) =>
            button(text`Delete`, () => void send(type, { id }), 'live-presets-delete');
        rows.replaceChildren(
            ...groups.flatMap((group) => [
                heading(group),
                ...own
                    .filter((each) => each.group === group)
                    .map(({ id, name }) =>
                        row(
                            name,
                            tick(id),
                            button(text`Run`, () => run(name, [id])),
                        ),
                    ),
            ]),
            heading(t(text`Your presets`)),
            ...(presets.length === 0
                ? [row(t(text`None yet. Search with a regular expression, then save it here.`))]
                : presets.map(({ id, name }) =>
                      row(
                          name,
                          tick(id),
                          button(text`Run`, () => run(name, [id])),
                          removal('texts.deletePreset', id),
                      ),
                  )),
            heading(t(text`Lists`)),
            ...(lists.length === 0
                ? [row(t(text`None yet.`))]
                : lists.map(({ id, name, presetIds }) =>
                      row(
                          name,
                          button(text`Run`, () => run(name, presetIds)),
                          removal('texts.deleteList', id),
                      ),
                  )),
        );
    };

    dom.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        close();
        view.focus();
    });

    draw();
    const stop = createRoot((dispose) => {
        createEffect(
            // Read in full, as a view changes in place.
            () => JSON.stringify(shown() ?? null),
            (now) => {
                stored = (JSON.parse(now) as PresetsView | null) ?? { presets: [], lists: [] };
                draw();
            },
        );
        return dispose;
    });
    return { dom, top: false, destroy: stop };
}

export type Search = { readonly extension: Extension; readonly togglePresets: (view: EditorView) => void };

/** Find and replace, and a panel of searches and cleanups to run again. */
export function searching(options: SearchOptions): Search {
    const setOpen = StateEffect.define<boolean>();
    const show = (view: EditorView, isOpen: boolean): void => {
        view.dispatch({ effects: setOpen.of(isOpen) });
    };
    const isOpen = StateField.define({
        create: () => false,
        update: (open, tr) => tr.effects.reduce((now, effect) => (effect.is(setOpen) ? effect.value : now), open),
        provide: (field) =>
            showPanel.from(field, (open) =>
                open ? (view) => presetsPanel(view, () => show(view, false), options) : null,
            ),
    });
    return {
        extension: [
            search({ top: false }),
            // The page's commands bind the others.
            keymap.of(searchKeymap.filter(({ key }) => key === 'Escape')),
            isOpen,
        ],
        togglePresets: (view) => show(view, !view.state.field(isOpen)),
    };
}
