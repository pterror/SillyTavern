import { redo, selectAll, undo } from '@codemirror/commands';
import {
    findNext,
    findPrevious,
    gotoLine,
    openSearchPanel,
    selectNextOccurrence,
    selectSelectionMatches,
} from '@codemirror/search';
import type { EditorView } from '@codemirror/view';
import * as format from '@pterror/interact-markdown/format';
import type { Tool } from '@pterror/interact-text/tool-buttons';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { labelOfTool } from './keys.ts';
import type { Paste } from './paste.ts';

/** The bar's tools where the user chose none; an editor may lack `find`. */
const DEFAULT_BAR = [
    'bold',
    'italic',
    'underline',
    'strike',
    'code',
    'heading',
    'link',
    'quote',
    'list',
    'codeBlock',
    'image',
    'find',
];

/** The tools of the bar, of those an editor has. `chosen`: the user's, in order. */
export const barTools = (chosen: unknown, tools: ReadonlyMap<string, Tool>): Tool[] => {
    const ids = Array.isArray(chosen) && chosen.length > 0 ? chosen : DEFAULT_BAR;
    return ids.flatMap((id) => tools.get(String(id)) ?? []);
};

const icon = (name: string) => () => {
    const made = document.createElement('i');
    made.className = `fa-solid ${name}`;
    made.ariaHidden = 'true';
    return made;
};

/** In px; null for a file the browser can't draw. */
async function sizeOf(file: File): Promise<{ width: number; height: number } | null> {
    try {
        const { width, height } = await createImageBitmap(file);
        return { width, height };
    } catch {
        return null;
    }
}

/** Puts an image file the user chooses into the text, with its size, so that its place is kept while it loads. */
function insertImage(view: EditorView, store: (file: File) => Promise<string | null>): boolean {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (file === undefined) return;
        void Promise.all([store(file), sizeOf(file)]).then(([address, size]) => {
            if (address === null || !view.dom.isConnected) return;
            const markdown = `![${file.name}](${address}${size === null ? '' : ` =${size.width}x${size.height}`})`;
            const at = view.state.selection.main.head;
            view.dispatch({
                changes: { from: at, insert: markdown },
                selection: { anchor: at + markdown.length },
                userEvent: 'input.format',
            });
        });
    });
    input.click();
    return true;
}

export type ToolOptions = {
    t: (text: Text) => string;
    paste: Paste;
    /** Shows the names in the text as written, or what they stand for. */
    raw: { toggle: () => void; isOn: () => boolean };
    /** Whether the editor can find and replace. */
    canFind: boolean;
    togglePresets: (view: EditorView) => void;
    /** Resolves to the address of the stored image; null when it couldn't be stored, which is said. */
    storeImage: (file: File) => Promise<string | null>;
    /** Where the document keeps its own history. */
    history: { undo?: (() => void) | undefined; redo?: (() => void) | undefined };
};

/** The tools an editor has, by id. */
export function editorTools(options: ToolOptions): ReadonlyMap<string, Tool> {
    const { t, paste, raw, canFind, togglePresets, storeImage, history } = options;
    const tool = (id: string, name: string, run: Tool['run'], more: Partial<Tool> & { label?: string } = {}): Tool => {
        const label = labelOfTool(id);
        return { id, label: label === undefined ? id : t(label), icon: icon(name), run, ...more };
    };
    const style = (id: Parameters<typeof format.toggleStyle>[0], name: string): Tool =>
        tool(id, name, format.toggleStyle(id), { isPressed: (state) => format.hasStyle(state, id) });
    const always = (act: () => void) => () => {
        act();
        return true;
    };
    const tools = [
        style('bold', 'fa-bold'),
        style('italic', 'fa-italic'),
        style('underline', 'fa-underline'),
        style('strike', 'fa-strikethrough'),
        style('code', 'fa-code'),
        tool('heading', 'fa-heading', format.heading, { label: t(text`Heading`), isPressed: format.inHeading }),
        tool('link', 'fa-link', format.link, { label: t(text`Link`), isPressed: format.inLink }),
        tool('quote', 'fa-quote-left', format.quote, { label: t(text`Quote`), isPressed: format.inQuote }),
        tool('list', 'fa-list-ul', format.list, { label: t(text`List`), isPressed: format.inList }),
        tool('codeBlock', 'fa-terminal', format.codeBlock, {
            label: t(text`Code block`),
            isPressed: format.inCodeBlock,
        }),
        tool('image', 'fa-image', (view) => insertImage(view, storeImage), { label: t(text`Image`) }),
        tool('macros', 'fa-file-code', always(raw.toggle), { isPressed: raw.isOn }),
        ...(canFind
            ? [
                  tool('find', 'fa-magnifying-glass', openSearchPanel),
                  tool(
                      'presets',
                      'fa-wand-magic-sparkles',
                      (view) => {
                          togglePresets(view);
                          return true;
                      },
                      { label: t(text`Find and replace presets`) },
                  ),
              ]
            : []),
        tool('findNext', 'fa-angle-down', findNext),
        tool('findPrevious', 'fa-angle-up', findPrevious),
        tool('selectMatches', 'fa-highlighter', selectSelectionMatches),
        tool('selectNextOccurrence', 'fa-i-cursor', selectNextOccurrence),
        tool('gotoLine', 'fa-hashtag', gotoLine),
        tool('undo', 'fa-rotate-left', history.undo === undefined ? undo : always(history.undo)),
        tool('redo', 'fa-rotate-right', history.redo === undefined ? redo : always(history.redo)),
        tool('selectAll', 'fa-object-group', selectAll),
        tool('pasteMode', 'fa-paste', paste.cycle, { isEnabled: paste.hasChoice }),
    ];
    return new Map(tools.map((each) => [each.id, each]));
}
