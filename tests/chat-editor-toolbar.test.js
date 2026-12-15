import { beforeAll, describe, expect, jest, test, mock } from 'bun:test';

const stubs = {
    'lib.js': ['DOMPurify'],
    'scripts/chat-text/surface.js': ['renderedText', 'grammarOf', 'lookOf', 'redrawEditor', 'textClasses'],
    'scripts/chat-text/search.js': ['liveSearch', 'showPresets'],
    'scripts/chat-text/suggest.js': ['macroSuggestions', 'mentionSuggestions'],
    'scripts/chat-text/tooltips.js': ['editorTooltips'],
    'scripts/chat-text/macros.js': ['macroCursorTooltip', 'macroPills', 'macroValueRequests', 'openableMacros'],
};
for (const [module, names] of Object.entries(stubs)) {
    mock.module(`../public/${module}`, () => Object.fromEntries(names.map(name => [name, {}])));
}

/** @type {typeof import('../public/scripts/chat-text/editor.js')} */
let editor;
/** @type {string[]} */
let chosen = [];

beforeAll(async () => {
    editor = await import('../public/scripts/chat-text/editor.js');
    editor.initChatEditors(/** @type {any} */ ({ toolbarChoice: () => chosen, t: (/** @type {TemplateStringsArray} */ strings) => strings[0] }));
});

/** @param {string[]} ids */
const toolsById = ids => new Map(ids.map(id => [id, /** @type {any} */ ({ id })]));

describe('formatting bar tools', () => {
    const formatting = ['bold', 'italic', 'underline', 'strike', 'code', 'heading', 'link', 'quote', 'list', 'codeBlock', 'image'];

    test('includes every formatting command and find and replace by default', () => {
        chosen = [];
        const all = toolsById([...formatting, 'macros', 'find', 'presets']);
        expect(editor.visibleTools(all).get().map(tool => tool.id)).toEqual([...formatting, 'find']);
    });

    test('omits find and replace in an editor without it', () => {
        chosen = [];
        expect(editor.visibleTools(toolsById(formatting)).get().map(tool => tool.id)).toEqual(formatting);
    });

    test('follows the chosen tools and their order', () => {
        chosen = ['presets', 'bold', 'nothing'];
        expect(editor.visibleTools(toolsById([...formatting, 'find', 'presets'])).get().map(tool => tool.id)).toEqual(['presets', 'bold']);
    });
});

describe('floating formatting bar place', () => {
    /** @type {typeof import('../public/scripts/chat-text/format-bar.js').floatingPlace} */
    let floatingPlace;
    beforeAll(async () => {
        ({ floatingPlace } = await import('../public/scripts/chat-text/format-bar.js'));
    });
    const area = { top: 0, left: 0, right: 1000, bottom: 800 };
    /** @param {number} left @param {number} top @param {number} [right] */
    const at = (left, top, right = left) => ({ left, right, top, bottom: top + 20 });

    test('goes above the selection, centered on it', () => {
        expect(floatingPlace({ start: at(400, 300), end: at(600, 300), width: 100, height: 30, area })).toEqual({ left: 450, top: 262 });
    });

    test('goes below the selection when there is no room above', () => {
        expect(floatingPlace({ start: at(400, 20), end: at(600, 60), width: 100, height: 30, area })).toEqual({ left: 450, top: 88 });
    });

    test('centers a selection over lines on its whole span', () => {
        expect(floatingPlace({ start: at(500, 300), end: at(100, 340), width: 100, height: 30, area })).toEqual({ left: 250, top: 262 });
    });

    test('stays inside the visible area with a margin', () => {
        expect(floatingPlace({ start: at(0, 300), end: at(10, 300), width: 100, height: 30, area }).left).toBe(8);
        expect(floatingPlace({ start: at(990, 300), end: at(1000, 300), width: 100, height: 30, area }).left).toBe(892);
        const keyboard = { ...area, bottom: 400 };
        expect(floatingPlace({ start: at(400, 10), end: at(600, 500), width: 100, height: 30, area: keyboard }).top).toBe(362);
        const scrolled = { top: 200, left: 50, right: 450, bottom: 600 };
        expect(floatingPlace({ start: at(0, 210), end: at(20, 210), width: 100, height: 30, area: scrolled })).toEqual({ left: 58, top: 238 });
    });
});

describe('expanded editor Tab keys', () => {
    /**
     * @param {string} doc
     * @param {number} anchor
     * @param {number} head
     * @param {string} key
     */
    async function pressed(doc, anchor, head, key) {
        const { EditorState } = await import('@codemirror/state');
        const { keymap } = await import('@codemirror/view');
        const state = EditorState.create({ doc, selection: { anchor, head }, extensions: [editor.tabKeys()] });
        const binding = state.facet(keymap).flat().find(candidate => candidate.key === key);
        const view = { state, dispatch(/** @type {any} */ ...specs) { view.state = view.state.update(...specs).state; } };
        binding?.run?.(/** @type {any} */ (view));
        return view.state.doc.toString();
    }

    test('inserts a tab or indents each selected line on Tab', async () => {
        expect(await pressed('ab', 1, 1, 'Tab')).toBe('a\tb');
        expect(await pressed('a\nb\nc', 0, 3, 'Tab')).toBe('\ta\n\tb\nc');
    });

    test('removes one tab from each selected line on Shift+Tab', async () => {
        expect(await pressed('\ta\n\tb\nc', 0, 5, 'Shift-Tab')).toBe('a\nb\nc');
    });
});
