import { beforeAll, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.document = /** @type {any} */ (window.document);

/** @type {Element[]} */
const stopped = [];
mock.module('../public/lib.js', () => ({ DOMPurify: { sanitize: (/** @type {string} */ html) => html } }));
mock.module('../public/scripts/chat-state.js', () => ({ chat: [] }));
mock.module('../public/scripts/chat-text/editors.js', () => ({ loadChatEditor: async () => ({}) }));
mock.module('../public/scripts/chat-text/macros.js', () => ({ macroValuePieces: () => ({}) }));
mock.module('../public/scripts/chat-text/policy.js', () => ({ chatHtmlPolicy: () => ({}) }));
mock.module('../public/scripts/chat-text/surface.js', () => ({
    MESSAGE_TEXT: 'message-text',
    REASONING_TEXT: 'reasoning-text',
    editPosition: () => 0,
    renderedText: () => '',
    showText: (/** @type {Element} */ element, /** @type {string} */ text) => { element.textContent = text; },
    stopText: (/** @type {Element} */ element) => { stopped.push(element); },
    textReader: () => ({}),
}));
mock.module('../public/scripts/macro-pill.js', () => ({ withFilledAbout: (/** @type {any} */ person) => person }));
mock.module('../public/scripts/macro-values.js', () => ({
    MacroValues: class {
        scope() {
            return null;
        }
        version() {
            return 0;
        }
        requestMacrosIn() {
            return Promise.resolve(false);
        }
        get valueOf() {
            return () => undefined;
        }
        get aboutOf() {
            return () => undefined;
        }
    },
    cachedMacroSources: () => [],
    macroScopeKey: () => '',
    speakerScope: () => null,
    takeScopeMacroValues: () => {},
}));

const TEXT = 'This message is damaged and can\'t be read.';
const good = (/** @type {string} */ mes) => ({ name: 'Ada', mes, is_user: false, extra: {} });
/** As the server gives it. */
const damaged = /** @type {ChatMessage} */ ({ damaged: true, name: '', mes: '', is_user: false, is_system: false, extra: {}, node_id: '2' });

/** @type {typeof import('../public/scripts/message-text.js')} */
let messages;

beforeAll(async () => {
    messages = await import('../public/scripts/message-text.js');
    messages.initMessageText(/** @type {any} */ ({
        settings: () => ({}),
        chatScope: () => null,
        macroPerson: () => null,
        substituteNames: (/** @type {string} */ s) => s,
        systemName: 'SillyTavern System',
        loreMarks: () => ({}),
        chatLinks: () => ({}),
        mediaAllowed: () => true,
        mediaBlocked: () => {},
        autoplay: () => false,
        t: (/** @type {string} */ s) => s,
    }));
});

function messageElement() {
    const element = document.createElement('div');
    element.className = 'mes';
    element.innerHTML = '<div class="mes_buttons"></div><div class="mes_text"></div>';
    const text = /** @type {HTMLElement} */ (element.querySelector('.mes_text'));
    const actions = /** @type {HTMLElement} */ (element.querySelector('.mes_buttons'));
    const show = (/** @type {ChatMessage} */ message) => {
        messages.showMessageText(text, message);
        messages.showMessageActions(element, message);
        return { text: text.textContent, actions: actions.style.display !== 'none' };
    };
    return { element, text, show };
}

test('a damaged message says so and has no actions, and the ones around it are as usual', () => {
    const shown = [good('Hello.'), damaged, good('Bye.')].map(message => messageElement().show(message));
    expect(shown).toEqual([
        { text: 'Hello.', actions: true },
        { text: TEXT, actions: false },
        { text: 'Bye.', actions: true },
    ]);
});

test('swiping from a damaged message to a good one brings the actions back', () => {
    const { show, text } = messageElement();
    show(good('Hello.'));
    expect(show(damaged)).toEqual({ text: TEXT, actions: false });
    expect(stopped).toContain(text);
    expect(show(good('Again.'))).toEqual({ text: 'Again.', actions: true });
});

test('redrawing a damaged message keeps its notice', () => {
    const { show, text } = messageElement();
    show(damaged);
    messages.redrawMessageText(text, damaged);
    expect(text.textContent).toBe(TEXT);
});
