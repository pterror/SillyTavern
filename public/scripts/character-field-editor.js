import { refreshCharInfoTabDimming } from './char-info-tab-dimming.js';
import { keepViewState } from './editor-layer.js';
import { newUi, newUiStarted } from './new-ui-page.js';
import { MacroValues } from './macro-values.js';
import { registerCommands } from './new-ui-page.js';
import { cardTextSetup, ownStyleScope, styleScopeOf } from './message-text.js';
import { loadChatEditor } from './chat-text/editors.js';
import { editPosition, showText, stopText } from './chat-text/surface.js';
import { drawerStackChanged, addLayer } from './drawer-stack.js';
import { withFilledAbout } from './macro-pill.js';
import { handleLightboxImage } from './image-lightbox.js';
import { textCount } from './text-count.js';

/**
 * @typedef {object} CharacterFieldEditorDeps
 * @property {() => import('./macro-values.js').MacroScope} macroScope
 * @property {(styleScope: string) => string} notesStyleScope the scope a card's creator's notes limit their styles to,
 *   given the element they are previewed in
 * @property {{ click_to_edit: boolean }} power_user
 * @property {() => boolean} autoSavesEdits whether an edit saves itself as it is typed
 * @property {(strings: TemplateStringsArray, ...values: any[]) => string} t
 * @property {(macroName: string) => import('./macro-pill.js').MacroPerson | null} macroPerson
 * @property {number} autoSaveTimeout
 * @property {(value: string) => Promise<boolean>} saveCreatorNotesField
 * @property {(value: string) => Promise<boolean>} saveDescriptionField
 * @property {(value: string, options?: { confirmed?: boolean }) => Promise<boolean>} saveGreetingField
 * @property {(value: string) => Promise<boolean>} saveSystemPromptField
 * @property {(value: string) => Promise<boolean>} savePostHistoryInstructionsField
 * @property {(value: string) => Promise<boolean>} savePersonalityField
 * @property {(value: string) => Promise<boolean>} saveScenarioField
 * @property {(value: string) => Promise<boolean>} saveCharacterNoteField
 * @property {(value: string) => Promise<boolean>} saveExampleMessagesField
 * @property {(title: string, text: string) => Promise<boolean>} confirmDiscard
 * @property {(id: string) => void} [onEdited] hears each edit of a field's text
 * @property {(id: string) => void} [onEditStart]
 * @property {(id: string) => void} [onEditEnd]
 * @property {() => string} [editorKey]
 */

/** @type {CharacterFieldEditorDeps} */
let deps = null;

const typedName = () => String($('#character_name_pole').val() ?? '');

/**
 * @typedef {object} EditableField
 * @property {() => (value: string, options?: { confirmed?: boolean }) => Promise<boolean>} save
 * @property {'greeting' | 'notes' | 'literal'} kind how its text is drawn
 * @property {string} [styleScope] where a notes field's styles apply
 */

/** @type {Record<string, EditableField>} */
const FIELDS = {
    creator_notes_textarea: { save: () => deps.saveCreatorNotesField, kind: 'notes', styleScope: '#creator_notes_preview' },
    description_textarea: { save: () => deps.saveDescriptionField, kind: 'notes', styleScope: '#description_preview' },
    greeting_field: { save: () => deps.saveGreetingField, kind: 'greeting' },
    system_prompt_textarea: { save: () => deps.saveSystemPromptField, kind: 'literal' },
    post_history_instructions_textarea: { save: () => deps.savePostHistoryInstructionsField, kind: 'literal' },
    personality_textarea: { save: () => deps.savePersonalityField, kind: 'literal' },
    scenario_pole: { save: () => deps.saveScenarioField, kind: 'literal' },
    depth_prompt_prompt: { save: () => deps.saveCharacterNoteField, kind: 'literal' },
    mes_example_textarea: { save: () => deps.saveExampleMessagesField, kind: 'literal' },
};

/**
 * @param {string} id
 * @param {MacroValues} values
 * @param {import('./message-text.js').StyleScope} own the scope of the place the field's text is shown in, for a field
 *   whose styles apply only there
 * @returns {import('./chat-text/surface.js').TextSetup}
 */
function fieldSetup(id, values, own) {
    const field = FIELDS[id];
    return cardTextSetup(field.kind, {
        values,
        person: name => deps.macroPerson(name),
        scope: field.styleScope === undefined ? own : styleScopeOf(deps.notesStyleScope(field.styleScope)),
    });
}

/** @type {{ id: string, original: string, userText: string, saving: boolean, at: number } | null} */
let activeEdit = null;

/** @type {Map<string, { next: string | null }>} */
const outsideWrites = new Map();

/** @type {ReturnType<typeof setTimeout> | null} */
let autoSaveTimer = null;

/** @type {Promise<unknown> | null} */
let autoSaveInFlight = null;

/**
 * @param {string} id
 * @returns {JQuery<HTMLTextAreaElement>}
 */
function getTextarea(id) {
    return /** @type {JQuery<HTMLTextAreaElement>} */ ($(`#${id}`));
}

// These values are authoritative; hidden textareas mirror them for the remaining form/export integrations.
const fieldValues = new Map();
const fieldConfigs = new Map();
const getValue = id => fieldValues.get(id) ?? '';
function putValue(id, value) {
    fieldValues.set(id, String(value ?? ''));
    getTextarea(id).val(String(value ?? ''));
}

// Form values retain the portable card text; the preview and editor hide the prefix.
const originalPrefixes = new Map();
const originalSaves = new Set();
const ORIGINAL_MACRO = /\{\{original\}\}/i;

/** @param {string} id @returns {string} */
function projectOriginal(id) {
    const value = getValue(id);
    if (!['system_prompt_textarea', 'post_history_instructions_textarea'].includes(id)) return value;
    const prefix = value.match(/^\{\{original\}\}(?:\r?\n)?/i)?.[0] ?? '';
    originalPrefixes.set(id, prefix);
    const body = value.slice(prefix.length);
    return body;
}

/** @param {string} id */
function updateOriginalControl(id) {
    publishField(id);
}

/** @param {string} id @param {string} body @returns {string} */
function originalValue(id, body) {
    return (originalPrefixes.get(id) ?? '') + body;
}

/** @param {string} id */
/** @param {string} id */
function getPanel(id) {
    return getTextarea(id).closest('.char_info_tab_panel');
}

/** @returns {boolean} */
function isMessageEditOpen() {
    return $('.mes_editor').length > 0 || $('.reasoning_editor').length > 0;
}

/**
 * @param {string} id
 * @returns {boolean}
 */
function isFieldInEdit(id) {
    return activeEdit?.id === id;
}

/** @returns {boolean} */
export function isFieldBeingEdited() {
    return activeEdit !== null && !activeEdit.saving;
}

/**
 * @returns {boolean}
 */
export function blockWhileFieldEditing() {
    if (!activeEdit) {
        return false;
    }
    if (getPanel(activeEdit.id)[0]?.checkVisibility({ visibilityProperty: true })) {
        flashEditControls();
    } else {
        const { t } = deps;
        toastr.warning(t`A field is being edited - confirm or cancel it first.`);
    }
    return true;
}

/**
 * @param {string} id
 * @param {string} value
 */
export function setFieldValue(id, value) {
    if (isFieldInEdit(id)) {
        return;
    }
    putValue(id, value);
    refreshFieldPreview(id);
    showDraftNotice(id);
}

/**
 * @param {string} id
 * @returns {import('./macro-values.js').MacroScope}
 */
function macroScopeOf(id) {
    const scope = deps.macroScope();
    return id === GREETING_FIELD_ID ? { ...scope, name2: typedName() } : scope;
}

function publishField(id) {
    if (!newUiStarted() || !deps) return;
    const body = projectOriginal(id);
    const draft = readDraft(id);
    newUi().characterFields.show(id, {
        owner: deps.editorKey?.() ?? '', body,
        at: activeEdit?.id === id ? activeEdit.at ?? 0 : 0,
        editing: isFieldInEdit(id), saving: isFieldInEdit(id) && activeEdit.saving,
        draft: draft !== null && draft !== getValue(id),
        original: Boolean(originalPrefixes.get(id)), customOriginal: ORIGINAL_MACRO.test(body),
        originalBusy: originalSaves.has(id), expanded: maximizedPanels.has(id),
    });
}

function refreshFieldPreview(id) {
    refreshCharInfoTabDimming();
    publishField(id);
}

/**
 * @returns {boolean}
 */
export function blockFieldEditStart() {
    if (blockWhileFieldEditing()) {
        return true;
    }
    if (isMessageEditOpen()) {
        const { t } = deps;
        toastr.warning(t`A message is being edited - confirm or cancel it first.`);
        return true;
    }
    return false;
}

/**
 * @param {string} id
 * @param {number} [at]
 */
export function beginEdit(id, at = 0) {
    if (originalSaves.has(id)) return;
    if (activeEdit?.id === id) {
        return;
    }
    if (blockFieldEditStart()) {
        return;
    }
    const text = getValue(id);
    activeEdit = { id, original: text, userText: text, saving: false, at };
    drawerStackChanged();
    deps.onEditStart?.(id);
    projectOriginal(id);
    publishField(id);
}

let fieldEditor = null;

/** The shared editor is a widget inside a host owned and disposed by Solid. */
function mountFieldEditor(host, id, text, at) {
    const values = new MacroValues(() => macroScopeOf(id));
    const scope = ownStyleScope();
    const holder = { id, editor: null, ended: false, stopped: false, values };
    fieldEditor = holder;
    const config = fieldConfigs.get(id);
    const loaded = (async () => {
        try {
            const valuesLearned = values.requestMacrosIn(text);
            const { chatEditor } = await loadChatEditor();
            if (holder.ended) return;
            const classes = config.previewClass.split(' ').filter(name => !name.startsWith('field_preview')).join(' ');
            holder.editor = chatEditor({
                parent: host, setup: fieldSetup(id, values, scope), macroValue: values.valueOf, macroValues: values, speaker: '',
                person: name => withFilledAbout(deps.macroPerson(name), name, values.aboutOf), initial: text,
                edited: edited => fieldEdited(id, edited),
                save: async saved => { if (!await FIELDS[id].save()(originalValue(id, saved))) throw new Error('The field was not saved'); },
                className: `field_editor ${classes}`, placeholder: config.placeholder,
                presetContext: () => ({ characterName: typedName() }),
            });
            holder.editor.place(Math.min(at, text.length));
            holder.editor.view.focus();
            if (await valuesLearned && !holder.ended) holder.editor.redraw();
        } catch (error) {
            if (holder.ended) return;
            console.error('The editor could not be loaded', error);
            toastr.error(deps.t`The editor could not be loaded.`);
            if (activeEdit?.id === id) endEdit();
        }
    })();
    const widget = {
        text: () => holder.editor?.text() ?? text,
        async save() { await loaded; if (holder.editor && !holder.ended) await holder.editor.save(); },
        focus() { const view = holder.editor?.view; if (!view) return; view.requestMeasure(); view.focus(); view.dispatch({ selection: view.state.selection, scrollIntoView: true }); },
        stop() { if (holder.stopped) return; holder.stopped = true; holder.ended = true; holder.editor?.stop(); if (fieldEditor === holder) fieldEditor = null; },
    };
    holder.widget = widget;
    return widget;
}

function unmountFieldEditor() {
    if (!fieldEditor) return;
    fieldEditor.ended = true;
    fieldEditor = null;
}

/**
 * Takes an edit of a field's text into its form value and draft, autosaving it when that is on
 * @param {string} id
 * @param {string} text
 */
function fieldEdited(id, text) {
    if (!isFieldInEdit(id)) return;
    updateOriginalControl(id);
    text = originalValue(id, text);
    putValue(id, text);
    activeEdit.userText = text;
    writeDraft(id, text, activeEdit.original);
    refreshCharInfoTabDimming();
    if (deps.autoSavesEdits()) scheduleAutoSave(id);
    publishField(id);
    deps.onEdited?.(id);
}

function endEdit() {
    const { id } = activeEdit;
    unmountFieldEditor();
    activeEdit = null;
    publishField(id);
    drawerStackChanged();
    deps.onEditEnd?.(id);
    refreshFieldPreview(id);
}

function cancelAutoSave() {
    if (autoSaveTimer !== null) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
    }
}

/**
 * Saves the text of the field's editor after a pause in its edits
 * @param {string} id
 */
function scheduleAutoSave(id) {
    cancelAutoSave();
    autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        const editor = fieldEditor?.id === id ? fieldEditor.widget : null;
        if (!editor) return;
        const value = originalValue(id, editor.text());
        const save = editor.save().then(() => true, (error) => {
            console.error('Field autosave failed', { id, error });
            return false;
        });
        autoSaveInFlight = save;
        void save.then((saved) => {
            if (autoSaveInFlight === save) {
                autoSaveInFlight = null;
            }
            if (!saved) return;
            if (isFieldInEdit(id)) {
                activeEdit.original = value;
                writeDraft(id, activeEdit.userText, value);
            } else if (readDraft(id) === value) {
                clearDraft(id);
            }
        });
    }, deps.autoSaveTimeout);
}

const GREETING_FIELD_ID = 'greeting_field';

const DRAFT_PREFIX = 'CharacterFieldDraft:';

/**
 * @param {string} id
 * @returns {string | null}
 */
function draftKey(id) {
    const owner = deps?.editorKey?.() ?? '';
    return owner && id !== GREETING_FIELD_ID ? `${DRAFT_PREFIX}${owner}:${id}` : null;
}

/**
 * @param {string} id
 * @returns {string | null}
 */
function readDraft(id) {
    const key = draftKey(id);
    if (!key) return null;
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/**
 * @param {string} id
 * @param {string} text
 * @param {string} stored
 */
function writeDraft(id, text, stored) {
    const key = draftKey(id);
    if (!key) return;
    try {
        if (text === stored) localStorage.removeItem(key);
        else localStorage.setItem(key, text);
    } catch {
        // Browser storage may be unavailable; the edit itself still holds the text.
    }
}

/** @param {string} id */
function clearDraft(id) {
    const key = draftKey(id);
    if (!key) return;
    try {
        localStorage.removeItem(key);
    } catch {
        // Nothing to forget.
    }
}

/**
 * @param {string} id
 */
function showDraftNotice(id) {
    if (!isFieldInEdit(id)) {
        const draft = readDraft(id);
        if (draft === getValue(id)) clearDraft(id);
    }
    publishField(id);
}

/** @param {string} id */
function restoreDraft(id) {
    const draft = readDraft(id);
    if (draft === null) return;
    const stored = getValue(id);
    putValue(id, draft);
    beginEdit(id);
    if (!isFieldInEdit(id)) { putValue(id, stored); publishField(id); return; }
    activeEdit.original = stored;
    activeEdit.userText = draft;
    publishField(id);
}

/**
 * @param {string} id
 * @param {string} value
 */
function scheduleOutsideWriteSave(id, value) {
    const pending = outsideWrites.get(id);
    if (pending) {
        pending.next = value;
        return;
    }
    const entry = { next: /** @type {string | null} */ (null) };
    outsideWrites.set(id, entry);
    const run = (/** @type {string} */ text) => FIELDS[id].save()(text)
        .catch((error) => {
            console.error('Saving a field written by code failed', { id, error });
        })
        .then(() => {
            if (entry.next === null) {
                outsideWrites.delete(id);
                return;
            }
            const next = entry.next;
            entry.next = null;
            return run(next);
        });
    void run(value);
}

/**
 * @param {string} id
 * @param {string} value
 */
function onCodeWrite(id, value) {
    if (!isFieldInEdit(id)) {
        refreshFieldPreview(id);
        scheduleOutsideWriteSave(id, value);
        return;
    }
    if (value === activeEdit.original) {
        return;
    }
    activeEdit.original = value;
    scheduleOutsideWriteSave(id, value);
    if (activeEdit.userText !== value) {
        putValue(id, activeEdit.userText);
        const { t } = deps;
        toastr.info(t`This field was changed by an extension while you were editing it. Its change was saved; your edit is still open, and confirming it replaces that change.`);
    }
}

async function confirmEdit() {
    if (!activeEdit || activeEdit.saving) {
        return;
    }
    const edit = activeEdit;
    edit.saving = true;
    publishField(edit.id);
    drawerStackChanged();
    cancelAutoSave();
    if (autoSaveInFlight) {
        await autoSaveInFlight;
        cancelAutoSave();
    }
    const value = getValue(edit.id);
    const saved = await FIELDS[edit.id].save()(value, { confirmed: true });
    edit.saving = false;
    publishField(edit.id);
    if (saved) edit.original = value;
    if (saved && activeEdit === edit) {
        endEdit();
    } else {
        drawerStackChanged();
    }
    if (saved) clearDraft(edit.id);
}

/**
 * Ends the edit of a field, putting back its saved text whatever the autosave setting.
 * @param {string} id
 * @returns {boolean} whether that field was in edit and is no longer
 */
export function discardFieldEdit(id) {
    if (!isFieldInEdit(id) || activeEdit.saving) return false;
    putValue(id, activeEdit.original);
    clearDraft(id);
    endEdit();
    return true;
}

function cancelEdit() {
    if (!activeEdit || activeEdit.saving) {
        return;
    }
    if (!deps.autoSavesEdits()) {
        putValue(activeEdit.id, activeEdit.original);
        clearDraft(activeEdit.id);
    }
    endEdit();
}

let askingToDiscard = false;

async function escapeEdit() {
    if (deps.autoSavesEdits()) {
        void confirmEdit();
        return;
    }
    const edit = activeEdit;
    if (getValue(edit.id) === edit.original) {
        cancelEdit();
        return;
    }
    if (askingToDiscard) return;
    askingToDiscard = true;
    const { t } = deps;
    let discard = false;
    try {
        discard = await deps.confirmDiscard(t`Discard your changes?`, t`What you typed in this field hasn't been saved.`);
    } finally {
        askingToDiscard = false;
    }
    if (activeEdit !== edit) return;
    if (discard) {
        cancelEdit();
    } else {
        focusEditing(edit.id);
    }
}

/**
 * @param {'confirm'|'escape'} key
 * @returns {boolean}
 */
/** @returns {boolean} whether a character field is being edited where it can be seen */
export function fieldEditOpen() {
    return activeEdit !== null && activeEdit !== undefined && getPanel(activeEdit.id).is(':visible');
}

export function handleFieldEditKey(key) {
    if (!fieldEditOpen()) {
        return false;
    }
    if (key === 'confirm') {
        void confirmEdit();
    } else {
        void escapeEdit();
    }
    return true;
}

/** @type {Map<string, { close: () => void }>} */
const maximizedPanels = new Map();

/**
 * @param {string} id
 */
function toggleMaximize(id) {
    const open = maximizedPanels.get(id);
    if (open) { open.close(); return; }
    const panel = getPanel(id)[0];
    if (!panel) return;
    const layer = newUi().characterFields.expand(panel, () => !isFieldInEdit(id), () => {
        maximizedPanels.delete(id);
        publishField(id);
        drawerStackChanged();
        focusEditing(id);
    });
    maximizedPanels.set(id, layer);
    publishField(id);
    focusEditing(id);
}

const TAB_RADIO = 'input[name="charInfoTabs_tab"]';

/** @returns {string | null} */
function editingTab() {
    if (!activeEdit) return null;
    const panelId = getPanel(activeEdit.id).attr('id') ?? '';
    return panelId.startsWith('charInfoTab_') ? panelId.slice('charInfoTab_'.length) : null;
}

function flashEditControls() {
    const panel = getPanel(activeEdit.id);
    panel.removeClass('field_edit_attention');
    void panel[0]?.offsetWidth;
    panel.addClass('field_edit_attention');
    setTimeout(() => panel.removeClass('field_edit_attention'), 800);
}

function initTabSwitchGuard() {
    const tabs = document.getElementById('charInfoTabs');
    if (!tabs) return;
    const blocks = (/** @type {string | null} */ value) => {
        const current = editingTab();
        return current !== null && value !== null && value !== current;
    };

    tabs.addEventListener('click', (event) => {
        const label = /** @type {Element} */ (event.target).closest?.('#charInfoTabs > .tab-title');
        const value = label?.querySelector(TAB_RADIO)?.getAttribute('value') ?? null;
        if (!blocks(value)) return;
        event.preventDefault();
        event.stopPropagation();
        flashEditControls();
    }, true);

    const { t } = deps;
    registerCommands(() => [{
        id: 'characterField.keepTab',
        label: t`Stay on the tab of the field being edited`,
        category: t`Editing`,
        keys: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Space'],
        typing: true,
        hidden: true,
        when: () => document.activeElement instanceof HTMLInputElement && document.activeElement.matches(TAB_RADIO) && editingTab() !== null,
        run: (event) => {
            // Space only selects the focused tab, which may be the edited one
            const radio = /** @type {HTMLInputElement} */ (document.activeElement);
            if (event instanceof KeyboardEvent && event.code === 'Space' && !blocks(radio.value)) return false;
            flashEditControls();
        },
    }], { target: tabs, capture: true });

    tabs.addEventListener('change', (event) => {
        if (!(event.target instanceof HTMLInputElement) || !event.target.matches(TAB_RADIO)) return;
        const current = editingTab();
        if (!blocks(event.target.value)) return;
        event.stopImmediatePropagation();
        const radio = tabs.querySelector(`${TAB_RADIO}[value="${current}"]`);
        if (radio instanceof HTMLInputElement) radio.checked = true;
        flashEditControls();
    }, true);
}

/**
 * @param {string} id
 */
function focusEditing(id) {
    if (isFieldInEdit(id) && fieldEditor?.id === id) fieldEditor.widget?.focus();
}

/**
 * @param {JQuery<HTMLElement>} panel
 * @param {boolean} maximized
 */
/** @param {CharacterFieldEditorDeps} dependencies */
export function initCharacterFieldEditor(dependencies) {
    deps = dependencies;
    initTabSwitchGuard();

    for (const id of Object.keys(FIELDS)) {
        getTextarea(id).on('input', function () {
            const value = String(this.value ?? '');
            fieldValues.set(id, value);
            if (id !== GREETING_FIELD_ID) onCodeWrite(id, value);
            else if (!isFieldInEdit(id)) refreshFieldPreview(id);
        });
    }
}

async function changeOriginal(id, checked) {
    if (originalSaves.has(id) || blockFieldEditStart()) {
        projectOriginal(id);
        return;
    }
    const owner = deps.editorKey();
    const previous = getValue(id);
    const body = projectOriginal(id);
    originalPrefixes.set(id, checked ? '{{original}}\n' : '');
    const value = originalValue(id, body);
    originalSaves.add(id);
    putValue(id, value);
    refreshFieldPreview(id);
    deps.onEdited?.(id);
    try {
        if (!await FIELDS[id].save()(value) && deps.editorKey() === owner) putValue(id, previous);
    } catch (error) {
        if (deps.editorKey() === owner) putValue(id, previous);
        console.error('Saving the default prompt option failed', { id, error });
        toastr.error(deps.t`The default prompt option could not be saved.`);
    } finally {
        originalSaves.delete(id);
        refreshFieldPreview(id);
        deps.onEdited?.(id);
    }
}

export function characterFieldsUi() {
    const hosts = Object.keys(FIELDS).map(id => {
        const host = document.getElementById(`${id}_surface`);
        const textarea = getTextarea(id)[0];
        const config = {
            originalHost: document.getElementById(`${id}_original`),
            id, host, controls: document.getElementById(`${id}_controls`), panel: getPanel(id)[0],
            previewId: host.dataset.previewId, previewClass: host.dataset.previewClass,
            placeholder: textarea.placeholder, original: ['system_prompt_textarea', 'post_history_instructions_textarea'].includes(id),
        };
        fieldConfigs.set(id, config);
        return config;
    });
    return {
        hosts,
        ready() { for (const id of Object.keys(FIELDS)) refreshFieldPreview(id); },
        remember: keepViewState,
        attach(element) { addLayer(element, document.getElementById('movingDivs') ?? document.body); drawerStackChanged(); },
        ports: {
            action(id, action, at = 0) {
                if (action === 'edit') beginEdit(id, at);
                if (action === 'confirm') void confirmEdit();
                if (action === 'cancel') cancelEdit();
                if (action === 'restore') restoreDraft(id);
                if (action === 'discard') { clearDraft(id); publishField(id); }
                if (action === 'expand') toggleMaximize(id);
            },
            original: (id, checked) => { void changeOriginal(id, checked); },
            editAt: (event, element) => editPosition(event, element, deps.power_user.click_to_edit),
            image: handleLightboxImage,
            reader(host, id) {
                const values = new MacroValues(() => macroScopeOf(id));
                const scope = ownStyleScope();
                let request = 0, stopped = false;
                return {
                    show(text) {
                        const current = ++request;
                        showText(host, text, fieldSetup(id, values, scope), { keepView: true });
                        void values.requestMacrosIn(text).then(() => {
                            if (!stopped && request === current) showText(host, text, fieldSetup(id, values, scope), { keepView: true });
                        });
                    },
                    stop() { stopped = true; request++; stopText(host); },
                };
            },
            editor: mountFieldEditor,
            count(host, id) {
                const counter = textCount(host, { t: deps.t, recounted: false });
                return { show: body => counter.show(originalValue(id, body)), stop: counter.stop };
            },
        },
    };
}
