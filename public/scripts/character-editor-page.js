import { viewHandle } from './view-state.js';
import { loadChatEditor } from './chat-text/editors.js';
import { cardTextSetup, ownStyleScope } from './message-text.js';
import { MacroValues } from './macro-values.js';
import { withFilledAbout } from './macro-pill.js';

// The old page's side of the character editor's page tab (packages/areas/character-editor): the field tab each tab
// shows, and the shared editor its fields are typed in.

/** @typedef {import('/ui/entry.js').StartOptions['characterEditor']} CharacterEditorOldPage */

/** @type {CharacterEditorOldPage} */
export const characterEditorPage = {
    fieldTab(session) {
        const view = viewHandle('char_info', { session });
        return {
            get: () => view.get('tab'),
            set: tab => view.set('tab', tab),
            watch: take => view.watch('tab', take),
            refresh: () => view.refresh(),
        };
    },
    editor(host, { avatar, kind, label, placeholder, text, edited, undo, redo }) {
        const values = new MacroValues(() => ({ avatar_url: avatar }));
        const scope = ownStyleScope();
        /** @type {import('./chat-text/editor.js').ChatEditor | null} */
        let made = null;
        let stopped = false;
        void (async () => {
            const initial = text.get().text;
            const valuesLearned = values.requestMacrosIn(initial);
            const { chatEditor, editorPage } = await loadChatEditor();
            if (stopped) return;
            const page = editorPage();
            /** @param {string} name */
            const person = name => page.person(name, '');
            made = chatEditor({
                parent: host,
                setup: cardTextSetup(kind, { values, person, scope }),
                macroValue: values.valueOf,
                macroValues: values,
                speaker: '',
                person: name => withFilledAbout(person(name), name, values.aboutOf),
                initial,
                text,
                edit: () => edited(),
                toolbar: false,
                tools: [
                    { id: 'undo', label: page.t`Undo`, run: () => (undo(), true) },
                    { id: 'redo', label: page.t`Redo`, run: () => (redo(), true) },
                ],
                className: 'field_editor character-editor-text macro_preview_content mes_text',
                label,
                placeholder,
            });
            if (await valuesLearned && !stopped) made.redraw();
        })().catch((error) => {
            console.error('[character editor] The field\'s editor could not be loaded:', error);
            toastr.error(String(error?.message ?? error));
        });
        return {
            unincluded: () => made?.unincluded() ?? { text: '', changes: [] },
            shown: () => made?.view.state.doc.toString() ?? '',
            latest: () => made?.latest(),
            stop() {
                stopped = true;
                made?.stop();
            },
        };
    },
    failed: message => toastr.warning(message),
};
