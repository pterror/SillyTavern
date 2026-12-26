import { isMac } from '@pterror/interact-keybinds/modifiers';
import type { Command, Commands } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

/** What runs a tool of the editor in focus. `id`: the tool's. */
type EditorCommand = {
    readonly id: string;
    readonly command: string;
    readonly keys: readonly string[];
    readonly label: Text;
    /** Off where the user turned the formatting keys off. */
    readonly isFormatKey?: true;
};

const format = (id: string, key: string, label: Text): EditorCommand => ({
    id,
    command: `format.${id}`,
    keys: [key],
    label,
    isFormatKey: true,
});
const edit = (id: string, keys: readonly string[], label: Text): EditorCommand => ({
    id,
    command: `editor.${id}`,
    keys,
    label,
});

const COMMANDS: readonly EditorCommand[] = [
    format('bold', '$mod+b', text`Bold`),
    format('italic', '$mod+i', text`Italic`),
    format('underline', '$mod+u', text`Underline`),
    format('code', '$mod+e', text`Code`),
    format('strike', '$mod+shift+backquote', text`Strikethrough`),
    {
        id: 'macros',
        command: 'format.macros',
        keys: ['$mod+shift+m'],
        label: text`Show name macros as written`,
    },
    edit('find', ['$mod+f'], text`Find and replace`),
    edit('findNext', ['F3', '$mod+g'], text`Find the next match`),
    edit('findPrevious', ['shift+F3', '$mod+shift+g'], text`Find the previous match`),
    edit('selectMatches', ['$mod+shift+l'], text`Select every match of the selection`),
    edit('selectNextOccurrence', ['$mod+d'], text`Select the next match of the selection`),
    edit('gotoLine', ['$mod+alt+g'], text`Go to a line`),
    edit('undo', ['$mod+z'], text`Undo`),
    edit('redo', ['$mod+shift+z', ...(isMac ? [] : ['ctrl+y'])], text`Redo`),
    edit('selectAll', ['$mod+a'], text`Select all`),
    edit('pasteMode', ['$mod+alt+v'], text`Change how the paste is kept`),
];

const commandOf = (tool: string): EditorCommand | undefined => COMMANDS.find(({ id }) => id === tool);

/** The words for a tool that a command runs. */
export const labelOfTool = (tool: string): Text | undefined => commandOf(tool)?.label;

/** `toolInFocus`: runs a tool of the editor in focus; null where that has none such. */
export const editorCommands = (options: {
    toolInFocus: (tool: string) => (() => boolean) | null;
    hasFormatKeys: () => boolean;
    t: (text: Text) => string;
}): Command[] =>
    COMMANDS.map(({ id, command, keys, label, isFormatKey }) => ({
        id: command,
        label: options.t(label),
        category: options.t(text`Formatting`),
        keys,
        typing: true,
        when: () => (isFormatKey !== true || options.hasFormatKeys()) && options.toolInFocus(id) !== null,
        run: () => options.toolInFocus(id)?.() ?? false,
    }));

/** The first binding of a tool's command. */
export function bindingOfTool(commands: Commands, tool: string): string | undefined {
    const command = commandOf(tool)?.command;
    return command === undefined ? undefined : commands.all().find(({ id }) => id === command)?.keys?.[0];
}

const ARIA_NAMES: Readonly<Record<string, string>> = {
    $mod: isMac ? 'Meta' : 'Control',
    alt: 'Alt',
    shift: 'Shift',
    ctrl: 'Control',
    control: 'Control',
    meta: 'Meta',
    cmd: 'Meta',
};

/** A binding as `aria-keyshortcuts` has it, e.g. `Control+Alt+V`; undefined for one of several steps. */
export function ariaKeys(binding: string | undefined): string | undefined {
    if (binding === undefined || binding.trim().includes(' ')) return undefined;
    return binding
        .split('+')
        .map((part) => {
            const key = part.trim().toLowerCase();
            return ARIA_NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
        })
        .join('+');
}
