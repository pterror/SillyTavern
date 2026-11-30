import { beforeAll, expect, jest, test } from '@jest/globals';

/** @type {{ scope: () => any }[]} */
const made = [];

jest.unstable_mockModule('../public/scripts/drawer-stack.js', () => ({ drawerStackChanged: () => {} }));
jest.unstable_mockModule('../public/scripts/image-lightbox.js', () => ({ handleLightboxImage: () => {} }));
jest.unstable_mockModule('../public/scripts/macro-values.js', () => ({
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
jest.unstable_mockModule('../public/scripts/new-ui-page.js', () => ({ attachActions: () => () => {}, onceStarted: () => () => {}, newUi: () => ({}) }));
jest.unstable_mockModule('../public/scripts/message-text.js', () => ({ cardTextSetup: () => ({}) }));
jest.unstable_mockModule('../public/scripts/chat-text/editors.js', () => ({ loadChatEditor: () => new Promise(() => {}) }));
jest.unstable_mockModule('../public/scripts/chat-text/surface.js', () => ({ editPosition: () => 0, showText: () => {}, stopText: () => {} }));
jest.unstable_mockModule('../public/scripts/macro-pill.js', () => ({ withFilledAbout: (/** @type {any} */ person) => person }));

/** @type {typeof import('../public/scripts/text-box-editor.js')} */
let textBoxes;
let open = { avatar_url: 'Ada.png' };

beforeAll(async () => {
    globalThis.HTMLTextAreaElement = /** @type {any} */ (class {});
    globalThis.document = /** @type {any} */ ({ querySelectorAll: () => [] });
    textBoxes = await import('../public/scripts/text-box-editor.js');
    textBoxes.initTextBoxes({ macroScope: () => open, macroPerson: () => null, power_user: { click_to_edit: false }, t: (/** @type {any} */ s) => s });
});

test('fills macros from the open chat in a text box made at page start', () => {
    const ports = textBoxes.promptTextPorts({});
    open = { avatar_url: 'Bo.png' };
    ports.reader(/** @type {any} */ ({ textContent: '' })).show('{{user}}');
    ports.editor(/** @type {any} */ ({}), '{{user}}', 0, () => {}, () => {});
    expect(made.map(values => values.scope())).toEqual([{ avatar_url: 'Bo.png' }, { avatar_url: 'Bo.png' }]);
    open = { group_id: 'g' };
    expect(made.map(values => values.scope())).toEqual([{ group_id: 'g' }, { group_id: 'g' }]);
});

test('keeps a given scope whichever chat is open', () => {
    made.length = 0;
    const fixed = { avatar_url: 'Cy.png' };
    const ports = textBoxes.promptTextPorts({ scope: () => fixed });
    open = { avatar_url: 'Bo.png' };
    ports.reader(/** @type {any} */ ({ textContent: '' })).show('{{user}}');
    expect(made.map(values => values.scope())).toEqual([fixed]);
});
