import { history } from '@codemirror/commands';
import { Compartment, StateField } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder as placeholderText } from '@codemirror/view';
import { formatKey } from '@pterror/interact-keybinds/format-key';
import { formatSteps } from '@pterror/interact-keybinds/format-steps';
import { overtype } from '@pterror/interact-markdown/overtype';
import { ruleDecorations, rulesChanged } from '@pterror/interact-text/decorations';
import { grammarLanguage } from '@pterror/interact-text/grammar-language';
import { overlays as drawnOverlays } from '@pterror/interact-text/overlays';
import { suggestions } from '@pterror/interact-text/suggestions';
import { textEditor } from '@pterror/interact-text/text-editor';
import type { TextEditorOptions } from '@pterror/interact-text/text-editor';
import type { Tool } from '@pterror/interact-text/tool-buttons';
import type { Overlay } from '@pterror/interact-text/viewer';
import type { DocumentEdits } from '@st/kit';
import type { Client } from '@st/page/client';
import type { Commands } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { sameValue } from '@st/protocol/voice';
import type { NameValues, TextVoice } from '@st/protocol/voice';
import { isGenerated } from './drawing.ts';
import type { Drawing, TextsAt } from './drawing.ts';
import { BROWSER_TEXT_AIDS, editorKeys, editorLook, escapePastPending, tabKeys } from './editor-base.ts';
import { createFormatBar } from './format-bar.ts';
import { ariaKeys, bindingOfTool } from './keys.ts';
import { cursorTooltip, isMacroOpen, macroWidget, openableMacros } from './macros.ts';
import { namesOf } from './names.ts';
import type { NameMacro, Names } from './names.ts';
import { pastes } from './paste.ts';
import type { Pills } from './pills.ts';
import { changeBetween, searching } from './search.ts';
import type { SettingOf } from './settings.ts';
import { mentions } from './suggest.ts';
import { barTools, editorTools } from './tools.ts';

export type EditorOptions = {
    readonly parent: HTMLElement;
    readonly voice: TextVoice;
    readonly label: string;
    readonly placeholder: string;
    /** Whether it can find and replace. */
    readonly find: boolean;
    /** Classes of the element around it. */
    readonly className: string;
    /** The text as it is stored, and which of the editor's edits that includes. */
    readonly text: TextEditorOptions['text'];
    /** Called after each edit made in the editor. */
    readonly edited: () => void;
    /** Undoes and redoes instead of the editor, where it can. */
    readonly history?: { undo?: (() => void) | undefined; redo?: (() => void) | undefined } | undefined;
    /** Whether Tab indents instead of moving on. */
    readonly tab?: boolean | undefined;
    readonly overlays?: readonly Overlay[] | undefined;
    /** Focused at once, the caret at this offset of the stored text. */
    readonly at?: number | undefined;
};

export type Editor = DocumentEdits & {
    readonly element: HTMLElement;
    /** Shows `text` in place of what is there. */
    readonly replace: (text: string) => void;
    /** Takes the names of a later voice of the text; the rest of how it is drawn stays as it was opened. */
    readonly voiced: (voice: TextVoice) => void;
    readonly stop: () => void;
};

/** Where an editor is, and what its texts ask there. */
export type EditorPlace = {
    readonly texts: TextsAt;
    readonly client: Client;
    readonly settingOf: SettingOf;
    /** What the names stand for in a text that doesn't say. */
    readonly names: () => Names;
    readonly storeImage: (file: File) => Promise<string | null>;
};

export type Editors = ReturnType<typeof createEditors>;

/** CodeMirror's documents have `\n` for every line break. */
const normalized = (stored: string): string => stored.replace(/\r\n?/g, '\n');
/** Where offset `at` of a stored text is in the editor's document. */
const placeOf = (stored: string, at: number): number => at - (stored.slice(0, at).match(/\r\n/g)?.length ?? 0);

export function createEditors({
    drawing,
    pills,
    commands,
    t,
}: {
    drawing: Drawing;
    pills: Pills;
    commands: Commands;
    t: (text: Text) => string;
}) {
    const formatBar = createFormatBar();
    const toolsOf = new WeakMap<EditorView, ReadonlyMap<string, Tool>>();

    const open = (place: EditorPlace, options: EditorOptions): Editor => {
        const { texts, client, settingOf, names, storeImage } = place;
        const { parent, label, placeholder, edited, at } = options;
        const stored = options.text.get().text;
        const ownScope = drawing.newScope();
        /** The names of the voice's scope, once the server told them. */
        let told: Names | null = null;
        let isRaw = false;
        let latest: string | undefined;
        let isStopped = false;
        // What a model wrote, until the first edit: from then on it is the user's text.
        let voice: TextVoice = {
            ...options.voice,
            generated: options.voice.generated?.map(([from, to]) => [
                placeOf(stored, from),
                to === null ? null : placeOf(stored, to),
            ]),
        };
        const authorship = StateField.define({
            create: () => null,
            update(value, tr) {
                if (tr.docChanged && voice.generated !== undefined) voice = { ...voice, generated: undefined };
                return value;
            },
        });

        const said = (): Names => namesOf(voice.names);
        const isHere = () => voice.scope === undefined && (voice.names ?? null) === null;
        // The voice's names come first: they follow what they stand for (`voiced`), while those of its scope are as
        // they were when last asked for.
        const named = (name: NameMacro) => (isHere() ? names()[name] : (said()[name] ?? told?.[name]));
        const isLiteral = (from: number, to: number) => isGenerated(voice, from, to);
        const drawnBy = () => {
            const { grammar, rules, textClass } = texts.editing(voice, ownScope, () => ({
                named,
                isLiteral,
                macro: (name, source, from) =>
                    isRaw || isMacroOpen(view.state, from) || isLiteral(from, from + source.length)
                        ? undefined
                        : macroWidget(pills, name, source, named(name)),
            }));
            return [
                grammarLanguage(grammar),
                ruleDecorations(rules),
                EditorView.contentAttributes.of({ class: textClass }),
            ];
        };

        const holder = document.createElement('div');
        holder.className = `chat-editor ${options.className}`;
        const inner = document.createElement('div');
        holder.append(inner);

        const look = new Compartment();
        const paste = pastes({
            shows: drawing.reads,
            keys: () => ariaKeys(bindingOfTool(commands, 'pasteMode')),
            t,
        });
        const search = searching({
            t,
            client,
            context: () => ({ characterName: named('char')?.value ?? undefined }),
            findKeys: () => commands.displayedKeys('editor.find'),
        });
        const redraw = () => {
            view.dispatch({ effects: rulesChanged.of(undefined) });
        };
        const tools = editorTools({
            t,
            paste,
            raw: {
                isOn: () => isRaw,
                toggle() {
                    isRaw = !isRaw;
                    redraw();
                },
            },
            canFind: options.find,
            togglePresets: search.togglePresets,
            storeImage,
            history: options.history ?? {},
        });
        const extensions: Extension[] = [
            authorship,
            history(),
            keymap.of(editorKeys()),
            options.tab === true ? tabKeys() : [],
            EditorView.lineWrapping,
            editorLook(),
            cursorTooltip(pills, { named, isLiteral }),
            openableMacros(),
            escapePastPending(),
            drawSelection(),
            search.extension,
            overtype(),
            paste.extension,
            suggestions([mentions(named)]),
            EditorView.contentAttributes.of({
                ...BROWSER_TEXT_AIDS,
                'aria-multiline': 'true',
                ...(label === '' ? {} : { 'aria-label': label }),
            }),
            placeholder === '' ? [] : placeholderText(placeholder),
            drawnOverlays(options.overlays ?? []),
            formatBar({
                tools: () => barTools(settingOf('editor_toolbar'), tools),
                label: () => t(text`Formatting`),
                keyOf(tool) {
                    const binding = bindingOfTool(commands, tool);
                    return binding === undefined ? undefined : formatSteps(binding, (step) => formatKey(step));
                },
            }),
        ];
        const made = textEditor({
            parent: inner,
            text: options.text,
            edit(_changes, id) {
                latest = id;
                edited();
            },
            extensions: [extensions, look.of([])],
        });
        const { view } = made;
        const redrawAll = () => {
            view.dispatch({ effects: look.reconfigure(drawnBy()) });
        };
        redrawAll();
        toolsOf.set(view, tools);

        const askNames = async () => {
            const { scope } = voice;
            if (scope === undefined) return;
            const answer = await client.send('texts.namesOf', scope);
            if (isStopped || !answer.ok) return;
            const now = namesOf(answer.outcome as NameValues);
            if (sameValue(told, now)) return;
            told = now;
            redraw();
        };
        void askNames();
        // Whom the names stand for can change while the user is elsewhere on the page.
        const onFocusIn = (event: FocusEvent) => {
            if (!(event.relatedTarget instanceof Node && holder.contains(event.relatedTarget))) void askNames();
        };
        holder.addEventListener('focusin', onFocusIn);
        const stopFollowing = texts.onSettings(redrawAll);

        // Into the page only now, drawn as it will be: an editor that grows as it is made would move what is under it,
        // and one in a text's place (the kit's `replaces`) would be shorter than the text for a moment.
        parent.append(holder);
        if (at !== undefined) {
            const anchor = Math.min(placeOf(stored, at), view.state.doc.length);
            view.dispatch({ selection: { anchor }, scrollIntoView: true });
            view.focus();
        }

        return {
            element: holder,
            unincluded() {
                const { text: base, changes: composed } = made.unconfirmed();
                const changes: { from: number; to: number; insert: string; deleted: string }[] = [];
                composed.iterChanges((from, to, _fromB, _toB, insert) => {
                    changes.push({ from, to, insert: insert.toString(), deleted: base.slice(from, to) });
                });
                return { text: base, changes };
            },
            shown: () => view.state.doc.toString(),
            latest: () => latest,
            replace(next) {
                const change = changeBetween(view.state.doc.toString(), normalized(next));
                if (change !== null) view.dispatch({ changes: change });
            },
            voiced(next) {
                if (sameValue(next.names ?? null, voice.names ?? null)) return;
                voice = { ...voice, names: next.names };
                redraw();
            },
            stop() {
                isStopped = true;
                stopFollowing();
                made.stop();
                holder.remove();
            },
        };
    };

    return {
        open,
        /** Runs a tool of the editor in focus; null where that has none such. */
        toolInFocus(tool: string): (() => boolean) | null {
            const focused = document.activeElement?.closest<HTMLElement>('.cm-editor') ?? null;
            const view = focused === null ? null : EditorView.findFromDOM(focused);
            const found = view === null ? undefined : toolsOf.get(view)?.get(tool);
            return view === null || found === undefined ? null : () => found.run(view);
        },
    };
}
