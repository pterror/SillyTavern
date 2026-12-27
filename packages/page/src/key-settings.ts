import { rebind } from '@pterror/interact-keybinds/rebind';
import { rebindKeys, rebindMouse } from '@pterror/interact-keybinds/rebind-inputs';
import { recording } from '@pterror/interact-keybinds/recording';
import { splitBinding } from '@pterror/interact-keybinds/split-binding';
import { conflictPrompt } from '@pterror/interact-keybinds-settings/conflict-prompt';
import type { Input, Slot } from '@pterror/interact-keybinds-settings/settings';
import { settingsChip } from '@pterror/interact-keybinds-settings/settings-chip';
import { settingsConflict } from '@pterror/interact-keybinds-settings/settings-conflict';
import { settingsKeys } from '@pterror/interact-keybinds-settings/settings-keys';
import { settingsPrompt } from '@pterror/interact-keybinds-settings/settings-prompt';
import { settingsRecorder } from '@pterror/interact-keybinds-settings/settings-recorder';
import { settingsRow } from '@pterror/interact-keybinds-settings/settings-row';
import { categoryHeaders } from '@pterror/interact-list/category-headers';
import { groupMount } from '@pterror/interact-list/group-mount';
import { render } from '@pterror/interact-list/render';
import type { Commands } from './commands.ts';
import type { Strings } from './key-strings.ts';

// The keys and aliases of each command that isn't hidden. The keys are keybinds' settings panel, wired from its pieces
// the way its settings() is, because a row here has one more part: the command's aliases.

function inPrompt(event: Event): boolean {
    return event.composedPath().some((node) => node instanceof HTMLElement && node.dataset['keybinds'] === 'prompt');
}

/** What the user typed in an aliases field as a list, and back */
const SEPARATOR = /\s*,\s*/u;

/**
 * A row's aliases (`data-keybinds=aliases`), after what settingsRow() drew: the command's own as text, then a field
 * with the user's, separated by commas and stored when the field is left or Enter is pressed.
 */
function aliasPart(commands: Commands, id: string, label: string, strings: { aliases: string }): HTMLElement {
    const part = document.createElement('span');
    part.dataset['keybinds'] = 'aliases';
    const builtIn = commands.aliases.builtIn(id);
    if (builtIn.length > 0) {
        const own = document.createElement('small');
        own.textContent = builtIn.join(', ');
        part.append(own);
    }
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'text_pole';
    field.placeholder = strings.aliases;
    field.setAttribute('aria-label', `${strings.aliases}: ${label}`);
    field.autocomplete = 'off';
    field.spellcheck = false;
    field.addEventListener('change', () => {
        commands.aliases.setOwn(id, field.value.split(SEPARATOR));
    });
    part.append(field);
    return part;
}

/**
 * Rebuilt when the schema changes, not on override changes. Commands are paused while a binding is recorded. Returns a
 * function that removes the panel.
 */
export function keySettingsIn(
    commands: Commands,
    element: HTMLElement,
    strings: Strings & { aliases: string },
): () => void {
    const recorded = (input: Input): Input => ({
        ...input,
        record: (options) => {
            const resume = commands.pause();
            const stop = input.record(options);
            return () => {
                stop();
                resume();
            };
        },
    });
    const inputs = [recorded(rebindKeys({ strings })), recorded(rebindMouse({ strings }))];
    const inputOf = (field: Slot['field']) => inputs.find((input) => input.field === field);
    const lookupOf = (field: Slot['field']) => inputOf(field)?.lookup ?? ((binding: string) => binding);
    const parts = (slot: Slot, binding: string) => inputOf(slot.field)?.parts(binding) ?? [binding];

    const make = (schema: ReturnType<Commands['schema']>): (() => void) => {
        const edits = rebind({ overrides: commands.overrides, schema });
        const conflict = conflictPrompt({
            bindings: edits.bindings,
            lookupOf,
            put: edits.put,
            replace: edits.replace,
        });
        const recordedNow = recording<Slot>({
            done: conflict.assign,
            takesSuffix(slot, binding) {
                try {
                    lookupOf(slot.field)(splitBinding(binding).suffix === '' ? `${binding}:up` : binding);
                    return true;
                } catch {
                    return false;
                }
            },
        });
        const record = (slot: Slot) => {
            conflict.cancel();
            recordedNow.start(slot);
        };
        const keys = settingsKeys(schema, strings);
        const headers = categoryHeaders({
            categoryOf: keys.groupOf,
            rendered: keys,
            // Several panels can be drawn at once, and the headers' ids are the page's.
            prefix: `key-settings-${Math.random().toString(36).slice(2)}`,
        });
        const groups = document.createElement('div');
        const resetAll = document.createElement('button');
        resetAll.type = 'button';
        resetAll.dataset['keybinds'] = 'reset-all';
        resetAll.textContent = strings.resetAll;
        resetAll.addEventListener('click', edits.resetAll);
        element.append(resetAll, groups);
        const row = settingsRow({
            changed: edits.changed,
            chip: settingsChip({ assign: conflict.assign, parts, record, remove: edits.remove, strings }),
            conflict,
            conflictElement: settingsConflict({
                accept: conflict.accept,
                cancel: conflict.cancel,
                labelOf: (id) => schema[id]?.label ?? id,
                strings,
            }),
            entryOf: (id) => {
                const entry = schema[id];
                return entry === undefined ? undefined : { ...edits.bindings.get()[id], label: entry.label };
            },
            inputsOf: () => inputs,
            prompt: settingsPrompt({
                parts,
                prompt: (slot, release) => inputOf(slot.field)?.prompt(release) ?? '',
                recording: recordedNow,
                strings,
            }),
            record,
            recording: recordedNow,
            reset: edits.reset,
            strings,
            // Heard for the user's aliases too: they are stored with the bindings.
            watch: edits.bindings.watch,
        });
        /** Each row's aliases part, kept so that a field being typed in stays the same element when its row is drawn anew */
        const aliasParts = new WeakMap<Element, HTMLElement>();
        const handle = render({
            create: (key) => headers.header(key) ?? document.createElement('div'),
            rendered: headers.rendered,
            facets: [
                {
                    apply(key, rowElement) {
                        if (typeof key !== 'string') return;
                        const entry = schema[key];
                        if (entry === undefined) return;
                        const part = aliasParts.get(rowElement) ?? aliasPart(commands, key, entry.label, strings);
                        aliasParts.set(rowElement, part);
                        const field = part.querySelector('input')!;
                        const typing = document.activeElement === field;
                        row.apply(key, rowElement);
                        const own = commands.aliases.own(key).join(', ');
                        if (!typing || field.value.split(SEPARATOR).filter(Boolean).join(', ') !== own)
                            field.value = own;
                        rowElement.append(part);
                        // Moving an element takes focus from it.
                        if (typing) field.focus();
                    },
                    watch: row.watch,
                },
            ],
            mount: groupMount({ container: groups, groupOf: headers.groupOf, labelIdOf: headers.labelIdOf }),
        });
        const stopRecorder = settingsRecorder({
            ignore: inPrompt,
            recordOf: (slot) => inputOf(slot.field)?.record,
            recording: recordedNow,
        });
        return () => {
            recordedNow.stop();
            stopRecorder();
            handle.stop();
            resetAll.remove();
            groups.remove();
        };
    };

    let appliedSchema = '';
    let stop: () => void = () => undefined;
    const remake = () => {
        const schema = commands.schema();
        const now = JSON.stringify(schema);
        if (now === appliedSchema) return;
        appliedSchema = now;
        stop();
        stop = make(schema);
    };
    remake();
    const stopWatching = commands.watch(remake);
    return () => {
        stopWatching();
        stop();
    };
}
