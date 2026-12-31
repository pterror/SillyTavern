import type { Overlay } from '@pterror/interact-text/viewer';
import type { Kit } from '@st/kit/host';
import type { Client } from '@st/page/client';
import type { Ui } from '@st/page/context';
import type { TextBoxPorts, TextCount } from '@st/page/text-box';
import { RECOVERIES_VIEW } from '@st/protocol';
import type { Thumbnail } from '@st/protocol';
import { sameValue, voice as voiced } from '@st/protocol/voice';
import type { NameScope, NameValues, TextVoice, Voice } from '@st/protocol/voice';
import { createEffect, createMemo, createRoot, untrack } from 'solid-js';
import { NAMES_VIEW } from '../protocol.ts';
import type { NamesView, TokenCount } from '../protocol.ts';
import { shownCount } from './count.ts';
import { createDrawing, spokenIn } from './drawing.ts';
import type { Editor, EditorOptions, EditorPlace, Editors } from './editor.ts';
import { showEnlarged } from './enlarged.ts';
import { editorCommands } from './keys.ts';
import { entryLinks } from './links.ts';
import type { EntryPorts } from './links.ts';
import { namesOf, withNames } from './names.ts';
import type { NameMacro } from './names.ts';
import { createPills } from './pills.ts';
import type { Macro } from './pills.ts';
import { messageDialect } from './settings.ts';
import type { SettingOf, Showing } from './settings.ts';
import { pillTooltips } from './tooltip.ts';

export { showEnlarged } from './enlarged.ts';
export type { EntryPorts } from './links.ts';
export type { SettingOf, Showing, TextSettingValues } from './settings.ts';

/** Where texts are: a tab, or the window. */
export type Where = {
    client: Client;
    settingOf: SettingOf;
    showing: Showing;
    /** Changes when `showing` answers otherwise. */
    shownBy: () => unknown;
};

/** A text box that isn't on the kit. */
export type BoxOptions = {
    reads: 'notes' | 'literal';
    label?: string;
    placeholder?: string;
    /** Classes of the element around the editor. */
    editorClass?: string;
    /** Whether Tab indents instead of moving on. */
    tab?: boolean;
    overlays?: readonly Overlay[];
    /** Whose names its text has; left out: those of where it is. */
    scope?: NameScope;
    /** Left out: the count that comes with the text, or for one that isn't stored, the server's. */
    count?: (host: HTMLElement, options?: { draft?: boolean }) => TextCount;
};

export type Texts = ReturnType<typeof createTexts>;
export type TextsIn = ReturnType<Texts['at']>;

/** The page's texts: how they are drawn, edited and what is told of the names in them. One for a window. */
export function createTexts({
    ui,
    animated,
    entries,
    formatKeys,
}: {
    ui: Pick<Ui, 'commands' | 'focusActions' | 'notices' | 't'>;
    /** Whether pictures may move. */
    animated: () => boolean;
    entries: EntryPorts;
    /** Whether the keys for formatting are on. */
    formatKeys: () => boolean;
}) {
    const { commands, focusActions, notices, t } = ui;
    const stillOf = ({ url, still }: Thumbnail) => (still !== null && !untrack(animated) ? still : url);
    const drawing = createDrawing({ pills: () => pills, t });
    const pills = createPills({
        t,
        pictureOf: stillOf,
        about: drawing.plainly,
    });
    pillTooltips(pills);
    entryLinks(entries, focusActions);

    // Loaded with the first editor.
    let editors: Editors | null = null;
    let loading: Promise<Editors> | null = null;
    const load = (): Promise<Editors> => {
        loading ??= import('./editor.ts').then(({ createEditors }) => {
            editors = createEditors({ drawing, pills, commands, t });
            return editors;
        });
        return loading;
    };
    commands.register(
        editorCommands({
            t,
            hasFormatKeys: () => untrack(formatKeys),
            toolInFocus: (tool) => editors?.toolInFocus(tool) ?? null,
        }),
        { capture: true },
    );

    /**
     * An editor, once it is loaded. `open`: null when it was stopped before. Until then `replace` keeps the text it is
     * opened with.
     */
    const opening = (place: EditorPlace, options: (text: string | null) => EditorOptions) => {
        let editor: Editor | null = null;
        let isStopped = false;
        let waiting: string | null = null;
        const opened = load().then(
            (loaded) => {
                if (isStopped) return null;
                editor = loaded.open(place, options(waiting));
                return editor;
            },
            (error: unknown) => {
                loading = null;
                console.error('The text editor could not be loaded:', error);
                if (!isStopped) notices.failed(String(error));
                return null;
            },
        );
        return {
            opened,
            now: () => editor,
            replace(text: string) {
                if (editor === null) waiting = text;
                else editor.replace(text);
            },
            stop() {
                isStopped = true;
                editor?.stop();
            },
        };
    };

    /** Needs an owner, whose end it lasts to. */
    const at = ({ client, settingOf, showing, shownBy }: Where) => {
        const view = client.view<NamesView>(NAMES_VIEW);
        // Read in full, as a view changes in place.
        const names = createMemo(() => namesOf(JSON.parse(JSON.stringify(view() ?? null)) as NameValues | null), {
            equals: sameValue,
        });
        const message = createMemo(() => messageDialect(settingOf, names()), { equals: sameValue });
        const namesNow = () => untrack(names);
        const texts = drawing.at({ message: () => untrack(message), names: namesNow, showing });
        createEffect(
            () => [message(), names(), shownBy()],
            () => texts.settingsChanged(),
            { defer: true },
        );

        const storeImage = async (file: File): Promise<string | null> => {
            const answer = await client.send('texts.image', {}, file);
            if (answer.ok) return answer.outcome as string;
            notices.failed(answer.error);
            return null;
        };
        const askCount = async (text: string): Promise<TokenCount | null> => {
            const answer = await client.send('texts.count', { text });
            return answer.ok ? (answer.outcome as TokenCount | null) : null;
        };
        const recoveryCount = client.view<number>(RECOVERIES_VIEW);
        const recoveries = createMemo(() => recoveryCount() ?? 0);
        const recounts = new Set<() => void>();
        createEffect(
            () => recoveries(),
            () => {
                for (const recount of recounts) recount();
            },
            { defer: true },
        );
        const place: EditorPlace = {
            texts,
            client,
            settingOf: (name) => untrack(() => settingOf(name)),
            names: namesNow,
            storeImage,
        };

        const kit: Required<Pick<Kit, 'userText' | 'userTextEditor'>> = {
            userText: (host) => texts.reader(host),
            userTextEditor(host, { document, voice, label, placeholder, find, at: caret }) {
                const spokenBy = (given: Voice | undefined): TextVoice =>
                    given === undefined ? { reads: 'notes' } : spokenIn(given);
                // The newest, which the editor is opened with: it may come before the editor is loaded.
                let spoken = spokenBy(voice);
                const { stop, now } = opening(place, () => ({
                    parent: host,
                    voice: spoken,
                    label,
                    placeholder,
                    find,
                    className: '',
                    text: { get: document.read, watch: document.watch },
                    edited: document.edited,
                    history: document,
                    at: caret,
                }));
                return {
                    unincluded: () => now()?.unincluded() ?? { text: '', changes: [] },
                    shown: () => now()?.shown() ?? '',
                    latest: () => now()?.latest(),
                    voiced(next) {
                        spoken = spokenBy(next);
                        now()?.voiced(spoken);
                    },
                    stop,
                };
            },
        };

        return {
            kit,

            /** `text` with the names of `scope`, or of here, filled in. */
            async filled(text: string, scope?: NameScope): Promise<string> {
                if (scope === undefined) return withNames(text, namesNow());
                const answer = await client.send('texts.namesOf', scope);
                if (!answer.ok) throw new Error(answer.error);
                return withNames(text, namesOf(answer.outcome as NameValues));
            },

            /** What a text box that isn't on the kit asks of the page. */
            box({
                reads,
                label = '',
                placeholder = '',
                editorClass = '',
                tab = false,
                overlays = [],
                scope,
                count = (host, how) => shownCount(host, t, how?.draft === true ? { ask: askCount, recounts } : null),
            }: BoxOptions): TextBoxPorts {
                const spoken: TextVoice = { reads, scope };
                const drawnReaders = new Map<HTMLElement, ReturnType<typeof texts.reader>>();
                return {
                    changed: () => undefined,
                    count,
                    editAt(event, element) {
                        for (const [host, reader] of drawnReaders)
                            if (element.contains(host)) return reader.pressed(event);
                        return event.defaultPrevented ? null : 0;
                    },
                    image(event, element) {
                        const image = event.target instanceof Element ? event.target.closest('img') : null;
                        const isOwn = image?.closest('a[href], button') ?? null;
                        if (image === null || event.defaultPrevented || (isOwn !== null && element.contains(isOwn)))
                            return false;
                        event.preventDefault();
                        event.stopPropagation();
                        // A double click is two clicks as well.
                        if (event.type === 'click') showEnlarged(image.src, image.alt, t);
                        return true;
                    },
                    reader(host) {
                        const reader = texts.reader(host, overlays);
                        drawnReaders.set(host, reader);
                        const { show, stop } = reader;
                        return {
                            show: (text) => show(text, [], voiced(spoken)),
                            stop() {
                                drawnReaders.delete(host);
                                stop();
                            },
                        };
                    },
                    editor(host, text, caret, changed, done) {
                        const { opened, now, replace, stop } = opening(place, (newer) => ({
                            parent: host,
                            voice: spoken,
                            label,
                            placeholder,
                            find: true,
                            className: editorClass,
                            text: {
                                get: () => ({ text: newer ?? text, includes: undefined }),
                                watch: () => () => undefined,
                            },
                            edited: () => changed(now()?.shown() ?? text),
                            tab,
                            overlays,
                            at: caret,
                        }));
                        let detach = () => {};
                        void opened.then((editor) => {
                            if (editor === null) done();
                            else detach = focusActions.attach(editor.element, { cancel: done });
                        });
                        return {
                            update: replace,
                            stop() {
                                detach();
                                stop();
                            },
                        };
                    },
                };
            },
        };
    };

    return {
        at,
        /** `at`, for as long as the page lasts. */
        atRoot: (where: Where) => createRoot(() => at(where)),
        /** For old code. */
        pill: (macro: Macro): HTMLElement => pills.pill(macro),
        /** The names a text can have. */
        macros: ['user', 'char', 'group'] satisfies NameMacro[],
    };
}
