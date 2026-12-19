import { beforeAll, expect, jest, test, mock } from 'bun:test';

/** @type {{ scope: () => any }[]} */
const made = [];

mock.module('../public/scripts/drawer-stack.js', () => ({ drawerStackChanged: () => {} }));
mock.module('../public/scripts/image-lightbox.js', () => ({ handleLightboxImage: () => {} }));
mock.module('../public/scripts/macro-values.js', () => ({
    MacroValues: class {
        /** @param {() => any} scope */
        constructor(scope) {
            this.scope = scope;
            made.push(this);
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
    fetchMacroValues: async () => ({ values: [], about: {} }),
}));
mock.module('../public/scripts/new-ui-page.js', () => ({ attachActions: () => () => {}, onceStarted: () => () => {}, newUi: () => ({}) }));
mock.module('../public/scripts/message-text.js', () => ({ cardTextSetup: () => ({}), ownStyleScope: () => ({}) }));
mock.module('../public/scripts/chat-text/editors.js', () => ({ loadChatEditor: () => new Promise(() => {}) }));
mock.module('../public/scripts/chat-text/surface.js', () => ({ editPosition: () => 0, showText: () => {}, stopText: () => {} }));
mock.module('../public/scripts/macro-pill.js', () => ({ withFilledAbout: (/** @type {any} */ person) => person }));

/** @type {typeof import('../public/scripts/text-box-editor.js')} */
let textBoxes;
let open = { avatar_url: 'Ada.png' };

beforeAll(async () => {
    globalThis.HTMLTextAreaElement = /** @type {any} */ (class {});
    globalThis.document = /** @type {any} */ ({ querySelectorAll: () => [] });
    textBoxes = await import('../public/scripts/text-box-editor.js');
    textBoxes.initTextBoxes({ macroScope: () => open, macroPerson: () => null, t: (/** @type {any} */ s) => s });
});

test('promptTextPorts: reads the macro scope from the open chat at use time', () => {
    const ports = textBoxes.promptTextPorts({});
    open = { avatar_url: 'Bo.png' };
    ports.reader(/** @type {any} */ ({ textContent: '' })).show('{{user}}');
    ports.editor(/** @type {any} */ ({}), '{{user}}', 0, () => {}, () => {});
    expect(made.map(values => values.scope())).toEqual([{ avatar_url: 'Bo.png' }, { avatar_url: 'Bo.png' }]);
    open = { group_id: 'g' };
    expect(made.map(values => values.scope())).toEqual([{ group_id: 'g' }, { group_id: 'g' }]);
});

test('promptTextPorts: keeps a given scope regardless of the open chat', () => {
    made.length = 0;
    const fixed = { avatar_url: 'Cy.png' };
    const ports = textBoxes.promptTextPorts({ scope: () => fixed });
    open = { avatar_url: 'Bo.png' };
    ports.reader(/** @type {any} */ ({ textContent: '' })).show('{{user}}');
    expect(made.map(values => values.scope())).toEqual([fixed]);
});
