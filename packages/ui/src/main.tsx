import { CharacterTags, DraftTags, TagManager } from '@st/tags/page';
import { PAGE as TAGS_PAGE } from '@st/tags/protocol';
import { Show, createEffect, createMemo, createRoot, createSignal, onCleanup, untrack } from 'solid-js';
import type { Connected } from './connect.tsx';
import { parkTabDialogs } from '@st/page/dialog';
import { PagePresets, PresetList } from '@st/presets/page';
import { localStorageOrNull, recentStore } from './recent-presets.ts';
import { KitProvider, anchorOf, iconClass, toElement, viewOf } from '@st/kit/host';
import type { IconName, View, Where } from '@st/kit';
import { KitRoot, editorOf, kitOf } from './kit-root.tsx';
import { CharacterHoverCard } from './character-hover-card.tsx';
import { RecentCharacters } from './recent-characters.tsx';
import { WithBeside, useBeside } from './tab-beside.tsx';
import type { Beside } from './tab-beside.tsx';
import { paletteRows } from './palette-rows.ts';
import { settingFinder } from './setting-finder.ts';
import { narrowWindow, sidebarCollapse } from './sidebar.ts';
import { upstreamWords } from './upstream-words.ts';
import { PAGE as PRESETS_PAGE, VIEW as PRESETS_VIEW, exportedFiles, importWarnings } from '@st/presets/protocol';
import type { PresetsView, UpstreamKind } from '@st/presets/protocol';
import { BACKUPS_PAGE, KEYS_PAGE } from '@st/protocol';
import type { ViewPush } from '@st/protocol';

export type { ViewPush } from '@st/protocol';
export { connect } from './connect.tsx';
export type { Connected } from './connect.tsx';
export { TRIGGER_MARK_CLASS, TRIGGER_MARK_EARLIER_CLASS } from '@st/protocol/name-styles';
import { createWindow } from '@st/page/client';
import type { Client } from '@st/page/client';
import { Bin } from '@st/bin/page';
import { ERASED_VIEW, PAGE as BIN_PAGE } from '@st/bin/protocol';
import type { ErasedView, Item as BinItem } from '@st/bin/protocol';
import { openDeviceStorage } from '@st/page/device-storage';
import { openUnconfirmed } from '@st/page/unconfirmed';
import { createCommands } from '@st/page/commands';
import type { Command, Overrides } from '@st/page/commands';
import { commandSurfaces } from '@st/page/command-surfaces';
import { createFocusActions } from '@st/page/focus-actions';
import type { Anchor } from '@st/page/command-surfaces';
import { documentNameStyleSheet } from '@st/page/name-styles';
import { inlineName, nameElement } from '@st/page/name';
import { RENDERED_VIEW } from '@st/protocol/name-styles';
import type { Declaration, NameStyleState } from '@st/protocol/name-styles';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { TabProvider, UiProvider, useTab } from '@st/page/context';
import type { Tab, Ui } from '@st/page/context';
import { Backgrounds, backgroundsCompat } from '@st/backgrounds/page';
import { BackgroundLayer } from './background-layer.ts';
import { PAGE as BACKGROUNDS_PAGE } from '@st/backgrounds/protocol';
import { WorldInfoSettings } from '@st/settings/world-info';
import { LevelSettings, NamedSetting, NewConnection, PageLevels, SettingsPage } from '@st/settings/page';
import type { Sought } from '@st/settings/page';
import {
    LIVE_VIEW,
    PAGE_TAGS,
    SETTINGS,
    TAGS,
    VIEW as SETTINGS_VIEW,
    pageIdOf,
    placeOfPage,
} from '@st/settings/protocol';
import type { ConnectionStatus, LiveView, PageTag, SettingsView } from '@st/settings/protocol';
import { appliedSettings } from '@st/settings/applied';
import type { Applied } from '@st/settings/applied';
import type { AppliedName, AppliedSettings } from '@st/settings/applied';
import { applyTokens } from '@st/settings/tokens';
import { Swipes, swipesCompat } from '@st/swipes/page';
import type { OpenedList, OldPage } from '@st/swipes/page';
import { LIST_VIEW as SWIPES_LIST_VIEW } from '@st/swipes/protocol';
import { Chat } from '@st/chats/page';
import { characterActions, characterCommands, characterInUse } from './character-actions.ts';
import type { OpenedHow } from './character-actions.ts';
import { characterDeletion } from './character-deletion.tsx';
import { characterLists } from './character-list.tsx';
import { chatCommands, chatOpening, chatPages, chatPorts, quietReply } from './chats.ts';
import { cardExport } from './card-export.ts';
import { mountCardStyles } from './card-styles.ts';
import { copyText } from './copy.ts';
import { Backups, backupPorts } from './backups.tsx';
import { applyBrowserFixes } from './browser-fixes.ts';
import { followClassButtons } from './class-buttons.ts';
import { connectionCommands } from './connection-commands.ts';
import { replyTo, takeOpenRouterKey } from './connection-extras.tsx';
import type { ConnectionPorts } from './connection-extras.tsx';
import { DebugMenu } from './debug-menu.tsx';
import { DeviceList, devicePorts, offerDevice } from './devices.tsx';
import { welcomeAtFirstRun } from './first-run.tsx';
import { followFocusStyles } from './focus-styles.ts';
import { poster } from './http.ts';
import { followNumberWheel } from './number-wheel.ts';
import { watchServerBuild } from './server-build.ts';
import { shownActions } from './tab-actions.ts';
import { watchTabUse } from './tab-use.ts';
import { upstreamPromptsImport } from './upstream-prompts.ts';
import { download } from '@st/kit';
import { LanguageChoice } from './language.tsx';
import { createAppearance, drawingKey } from './appearance.ts';
import type { TextShowing } from './appearance.ts';
import { createSeen } from './swipes-seen.ts';
import { createTexts, showEnlarged } from '@st/texts/page';
import type { TextsIn } from '@st/texts/page';
import { UsageStats } from '@st/usage-stats/page';
import { PAGE as USAGE_STATS_PAGE } from '@st/usage-stats/protocol';
import { PAGE as CHARACTERS_PAGE } from '@st/character-browser/protocol';
import type { Details, List } from '@st/characters/protocol';
import { CharacterEditor } from '@st/character-editor/page';
import type { Ports as CharacterEditorPorts } from '@st/character-editor/page';
import { createCardWork } from '@st/characters/page';
import { PAGE as CHARACTER_EDITOR_PAGE, subjectKey as characterSubject } from '@st/character-editor/protocol';
import { Help } from '@st/help/page';
import { PAGE as HELP_PAGE } from '@st/help/protocol';
import { Launcher, RecentHistory, characterFinder } from '@st/recent-history/page';
import type { OldPage as RecentHistoryOldPage } from '@st/recent-history/page';
import { PAGE as RECENT_HISTORY_PAGE, SIDEBAR_VIEW } from '@st/recent-history/protocol';
import type { SidebarView } from '@st/recent-history/protocol';
import { Layout, Rail, pageOpener, tabsCompat, tabsModel } from '@st/tabs/page';
import { ChatTarget } from '@st/tabs/page-kit';
import type { PageLabel } from '@st/tabs/page';
import type { Kind as TabKind } from '@st/tabs/protocol';
import { NameStyleScreen, nameStylesCompat } from '@st/name-styles/page';
import { PAGE as NAME_STYLES_PAGE } from '@st/name-styles/protocol';
import { Personas, personasCompat } from '@st/personas/page';
import { PAGE as PERSONAS_PAGE } from '@st/personas/protocol';
import { Worldbuilding, worldbuildingCompat } from '@st/worldbuilding/page';
import type { TextPorts } from '@st/worldbuilding/page';
import { PAGE as WORLDBUILDING_PAGE } from '@st/worldbuilding/protocol';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';

// Rail pages, in display order.
const RAIL_PAGES = [
    CHARACTERS_PAGE.id,
    WORLDBUILDING_PAGE.id,
    PERSONAS_PAGE.id,
    BACKGROUNDS_PAGE.id,
    RECENT_HISTORY_PAGE.id,
    pageIdOf('connection'),
    PRESETS_PAGE.id,
    pageIdOf('response'),
    pageIdOf('prompts'),
    pageIdOf('formatting'),
    pageIdOf('appearance'),
    USAGE_STATS_PAGE.id,
    NAME_STYLES_PAGE.id,
    BIN_PAGE.id,
    HELP_PAGE.id,
];

const SETTINGS_ICONS: Partial<Record<(typeof PAGE_TAGS)[number], IconName>> = {
    connection: 'connection',
    response: 'response',
    prompts: 'prompts',
    formatting: 'formatting',
    appearance: 'look',
};

type VideoConverter = (input: { buffer: Uint8Array; name: string }) => Promise<ArrayBuffer | Uint8Array>;

// A chosen file as the backgrounds page uploads it: a video as an animated WebP, through the video background add-on.
async function videoAsImage(chosen: Upload): Promise<Upload | Text> {
    // An Upload is a File: only the kit's chooseFiles makes one.
    const file = chosen as unknown as File;
    if (!file.type.startsWith('video/')) return chosen;
    const convert = (globalThis as { convertVideoToAnimatedWebp?: VideoConverter }).convertVideoToAnimatedWebp;
    if (!convert)
        return text`Video backgrounds need an add-on: ${'https://github.com/SillyTavern/Extension-VideoBackgroundLoader' as Data}`;
    try {
        const converted = await convert({ buffer: new Uint8Array(await file.arrayBuffer()), name: file.name });
        const image = new File([new Uint8Array(converted)], file.name.replace(/\.[^/.]+$/, '.webp'), {
            type: 'image/webp',
        });
        return image as unknown as Upload;
    } catch {
        return text`Couldn’t convert the video.`;
    }
}

/** The page of a window that `connect` started. */
export function start({ session, device, notices, translation, placeNotices }: Connected) {
    const { t } = translation;
    const made = (id: string, parent: HTMLElement) => {
        const element = document.createElement('div');
        element.id = id;
        parent.append(element);
        return element;
    };
    const backgroundLayer = made('bg1', document.body);
    // Gets class `tab-shows-<kind>` for the active tab's kind.
    const main = made('sheld', document.body);
    const tabStrip = made('tab_strip', main);
    // Owner id for dialogs opened outside any tab's body; they belong to whichever tab is the chat tab.
    const oldDialogs = 'old';
    const tabDialogs = parkTabDialogs(
        document,
        (element) => element.closest<HTMLElement>('.page-tab[data-tab]')?.dataset['tab'] ?? null,
        oldDialogs,
    );
    const nameStyleSheet = documentNameStyleSheet(document);
    const pageWindow = createWindow({
        act: session.act,
        home: session.home,
        nameStyleSheet,
        device: openDeviceStorage(session.account),
    });
    const erased = pageWindow.home.view<ErasedView>(ERASED_VIEW);
    createRoot(() => {
        createEffect(erased, (mark) => {
            if (mark !== undefined) void pageWindow.keepSince(mark);
        });
    });
    // After a tab is shown. Modal dialogs are left alone: `parkTabDialogs` hides them per tab.
    const closePopovers = () => {
        for (const popover of document.querySelectorAll<HTMLElement>('[popover="auto"]:popover-open'))
            popover.hidePopover();
    };
    const shown = closePopovers;
    const openPage = pageOpener(pageWindow, shown);
    const tabs = tabsCompat(pageWindow, openPage, shown);
    // The session that what isn't in a tab acts for: that of the tab with messages active last, else the window's.
    const acting = () => (tabs.view() === undefined ? session.lastChat() : tabs.chatTab()?.session) ?? session.home();
    const client = pageWindow.follow(() => untrack(acting));
    createRoot(() => {
        createEffect(acting, () => void client.sessionMoved(), { defer: true });
    });
    // Loads the trigger-mark CSS rules every chat uses.
    client.view(RENDERED_VIEW);
    // The theme's custom properties and color scheme follow the token settings as resolved for old code's tab.
    const root = document.documentElement;
    const tokens = applyTokens(client, pageWindow.home, root, (property) =>
        getComputedStyle(root).getPropertyValue(property),
    );
    const appearance = createAppearance({
        home: pageWindow.home,
        document,
        client,
        tokens,
        background: backgroundLayer,
        placeNotices,
    });
    // Like the character list, images follow the animated-thumbnails setting as resolved for old code's tab.
    const backgrounds = backgroundsCompat(client);
    const words = upstreamWords(t);
    const commands = createCommands({ aliasesOf: words.ofCommand });
    const settings = client.view<SettingsView>(SETTINGS_VIEW);
    const live = client.view<LiveView>(LIVE_VIEW);
    const sendsOnEnter = () => {
        const choice = untrack(() => appearance.inWindow('send_on_enter'));
        if (choice !== 'auto') return choice === 'enabled';
        // Where a keyboard on the screen has no other key for a new line.
        return !matchMedia('(pointer: coarse)').matches;
    };
    // The user's keys and aliases are the setting `keybindings`, for every window of the account.
    commands.keepBindingsIn({
        load: () => (untrack(settings)?.values['keybindings'] ?? {}) as Overrides,
        save: (overrides) =>
            void client
                .send('settings.set', { setting: 'keybindings', level: 'user', value: overrides })
                .then((set) => {
                    if (!set.ok) notices.failed(set.error);
                }),
        subscribe: (listener) =>
            createRoot((dispose) => {
                createEffect(
                    () => JSON.stringify(settings()?.values['keybindings'] ?? {}),
                    (stored) => {
                        listener(JSON.parse(stored) as Overrides);
                    },
                );
                return dispose;
            }),
    });
    const focusActions = createFocusActions(commands, t);
    const [soughtSetting, setSoughtSetting] = createSignal<(Sought & { session: string }) | null>(null);
    const openSetting = (page: string, setting: string) =>
        void tabs.openPageFromShown(page).then((opened) => {
            if ('error' in opened) notices.failed(opened.error);
            else setSoughtSetting({ session: opened.session, setting });
        });
    const surfaces = commandSurfaces({
        commands,
        focusActions,
        t,
        palette: {
            untyped: () => rows.untyped(),
            first: () => rows.first(),
            search: (typed) => rows.search(typed),
            tabs: () => rows.tabs(),
            rest: settingFinder({
                client,
                editorOf,
                t,
                words,
                open: (page, setting) => {
                    openSetting(page, setting);
                },
            }),
        },
    });
    const recentPeople = pageWindow.home.view<SidebarView>(SIDEBAR_VIEW);
    const rows = paletteRows({
        tabs: () => tabsView,
        shownActions: () => ofTab,
        recent: () => untrack(recentPeople)?.characters ?? [],
        find: characterFinder(client),
        goLast: (character, where) => goLast(character, where),
        available: () => new Set(commands.available().map(({ id }) => id)),
        t,
    });
    const ui: Ui = { client, commands, focusActions, notices, t };
    const texts = createTexts({
        ui,
        animated: backgrounds.animatedThumbnails,
        entries: {
            open: (book, entry) => void worldbuilding.openEntryAt(book, entry),
            peek: (name, shown) => worldbuilding.peek(name, shown),
            tap: (name, shown) => worldbuilding.tap(name, shown),
            unpeek: (to) => worldbuilding.unpeek(to),
            lastReply: (words) => {
                const last = drawnChats.around(words)?.line.lastReply();
                return last?.entriesUsed === undefined ? null : last.message;
            },
            used: async (reply, at) => {
                const answer = await client.send('activations.openers', { message: reply, at: [...at] });
                return answer.ok ? (answer.outcome as { book: string; entry: string }[]) : [];
            },
            openUsed: (words, reply) =>
                drawnChats.around(words)?.open({ is: 'entries', message: reply, anchor: anchorOf(words) }),
        },
        formatKeys: () => appearance.inWindow('enable_md_hotkeys'),
    });
    const textsOf = (client: Client, applied: Applied, showing: TextShowing) => ({
        client,
        settingOf: applied,
        showing,
        shownBy: () => drawingKey(applied),
    });
    const textsInWindow = texts.atRoot(textsOf(client, appearance.inWindow, appearance.textsInWindow));
    /** The text ports of worldbuilding, for texts drawn where `here` is. */
    const entryTexts =
        (here: TextsIn): TextPorts =>
        (overlays, label) =>
            here.box({ reads: 'literal', overlays, label });
    const kit = kitOf(commands, translation, {
        ...textsInWindow.kit,
        editKeys: focusActions.attach,
        iconsOnly: () => tokens.value('--st-icons-only') === '1',
    });
    // Tab for surfaces in the home session: the tab strip, the page-tab host and the empty-tab launcher, which opens
    // pages from the active tab.
    const windowTab: Tab = {
        id: 'window',
        session: session.home,
        client: pageWindow.home,
        active: () => (tabs.active()?.kind ?? 'new') === 'new',
        openPage: (page, how) => openPage(page, tabs.active()?.id ?? null, how),
    };
    const oldTab: Tab = {
        id: 'old',
        session: acting,
        client,
        active: () => tabs.active()?.kind === 'chat',
        openPage: tabs.openPage,
    };
    /** A page tab's page, with texts shown as its own settings say. */
    const InTab = (props: { page: (texts: TextsIn) => JSX.Element }) => {
        const { client } = useTab();
        const here = texts.at(textsOf(client, appliedSettings(client, pageWindow.home), appearance.textsIn(client)));
        return (
            <KitProvider value={{ ...kit, ...here.kit }}>
                <WithBeside>{props.page(here)}</WithBeside>
            </KitProvider>
        );
    };
    const mountIn = (container: HTMLElement, surface: () => JSX.Element, tab: Tab) =>
        render(
            () => (
                <KitRoot kit={kit} tokenPreview={tokens.preview}>
                    <UiProvider value={ui}>
                        <TabProvider value={tab}>{surface()}</TabProvider>
                    </UiProvider>
                </KitRoot>
            ),
            container,
        );
    const mount = (container: HTMLElement, surface: () => JSX.Element) => mountIn(container, surface, oldTab);
    // Page id -> page. Must be complete before the tabs are drawn (at the end of `start`).
    const pages: Record<string, PageLabel & { body: (texts: TextsIn) => JSX.Element }> = {};
    // Opens `page` in a tab and sends it `type`/`payload`. Resolves to an error message, or null.
    const showInPage = async (page: string, type: string, payload: unknown): Promise<string | null> => {
        const opened = await tabs.openPage(page);
        if ('error' in opened) return opened.error;
        const shown = await opened.client.send(type, payload);
        return shown.ok ? null : shown.error;
    };

    // Opens the editor of the character with id `character` from the active tab: in the tab already editing it, else the
    // group's preview tab, or a new tab if `permanent`. With `greeting`, switches to the greeting field tab and pages to
    // it. Resolves to an error message, or null.
    const openCharacterEditor = async (
        character: string,
        { permanent = false, greeting }: { permanent?: boolean; greeting?: { id: number; hash: number } } = {},
    ): Promise<string | null> => {
        const opened = await tabs.openPageFromShown(CHARACTER_EDITOR_PAGE.id, {
            subject: characterSubject(character),
            preview: !permanent,
        });
        if ('error' in opened) return opened.error;
        const shown = await opened.client.send('characterEditor.open', { character });
        if (!shown.ok) return shown.error;
        if (!greeting) return null;
        const switched = await opened.client.send('characterEditor.showTab', { tab: 'greeting' });
        if (!switched.ok) return switched.error;
        const paged = await opened.client.send('characterEditor.showGreeting', { ...greeting, order: Date.now() });
        return paged.ok ? null : paged.error;
    };
    const detailsOf = async (character: string): Promise<Details | null> => {
        const answer = await client.send('characters.details', { character });
        return answer.ok ? (answer.outcome as Details) : null;
    };
    // Opens whom the user plays on the Personas page if it is listed there, any other in the character editor. Resolves
    // to an error message, or null.
    const openPlayed = async (character: string): Promise<string | null> => {
        if ((await detailsOf(character))?.lists.includes('personas') !== true)
            return openCharacterEditor(character, { permanent: true });
        const opened = await tabs.openPageFromShown(PERSONAS_PAGE.id);
        if ('error' in opened) return opened.error;
        const shown = await opened.client.send('personas.open', { character });
        return shown.ok ? null : shown.error;
    };
    // Shows the character's whole picture beside the tab's content, or puts it away; without room, over the page.
    const showPicture = async (beside: Beside, character: string, name: string, thumbnail = '') => {
        const url = (await detailsOf(character))?.picture ?? thumbnail;
        if (url === '') return;
        const enlarge = () => {
            showEnlarged(url, name, t);
        };
        const draw = () => (
            <div class="beside-picture">
                <img src={url} alt={name} onClick={enlarge} />
                <button type="button" title={t('Close')} aria-label={t('Close')} onClick={beside.close}>
                    <i class="fa-solid fa-xmark" aria-hidden="true" />
                </button>
            </div>
        );
        if (!beside.toggle({ key: character, draw })) enlarge();
    };
    // Puts the character in `lists` and takes it out of the others. Resolves to an error message, or null.
    const listCharacter = async (character: string, lists: List[]): Promise<string | null> => {
        const answer = await client.send('characters.listed', { character, lists });
        return answer.ok ? null : answer.error;
    };
    // Opens a new-character editor from the active tab, in the group's preview tab or a new tab if `permanent`.
    // Resolves to an error message, or null.
    const newCharacter = async ({ permanent = false }: { permanent?: boolean } = {}): Promise<string | null> => {
        const opened = await tabs.openPageFromShown(CHARACTER_EDITOR_PAGE.id, {
            // Unique subject, so this doesn't reuse the last editor tab.
            subject: `new:${crypto.randomUUID()}`,
            preview: !permanent,
        });
        if ('error' in opened) return opened.error;
        const started = await opened.client.send('characterEditor.new', {});
        return started.ok ? null : started.error;
    };
    const openTags = async () => {
        const opened = await tabs.openPageFromShown(TAGS_PAGE.id);
        if ('error' in opened) notices.failed(opened.error);
    };
    // Ctrl, Alt, Cmd or middle click opens a permanent tab.
    const heldOpen = (event: Event | undefined) =>
        (event instanceof MouseEvent || event instanceof KeyboardEvent) &&
        (event.ctrlKey || event.altKey || event.metaKey || (event instanceof MouseEvent && event.button === 1));

    // Draws a kit dialog over the page until it answers.
    const askKit = <A,>(draw: (answer: (value: A) => void) => View): Promise<A> =>
        new Promise((resolve) => {
            const host = document.createElement('div');
            document.body.append(host);
            let answered = false;
            const dispose = mount(host, () =>
                toElement(
                    draw((value) => {
                        if (answered) return;
                        answered = true;
                        dispose();
                        host.remove();
                        resolve(value);
                    }),
                ),
            );
        });
    pages[BACKGROUNDS_PAGE.id] = {
        label: t('Backgrounds'),
        icon: 'backgrounds',
        body: () =>
            toElement(
                viewOf(Backgrounds, {
                    quietPrompt: quietReply(useTab().client),
                    prepare: videoAsImage,
                    levels: [
                        viewOf(ChatTarget, { home: pageWindow.home }),
                        viewOf(PageLevels, { place: 'backgrounds' }),
                    ],
                    thumbnailSize: viewOf(NamedSetting, { setting: 'theme/thumbnail_size' }),
                }),
            ),
    };
    // The background follows the active tab.
    const activeClient = () => {
        const session = tabs.active()?.session ?? null;
        return session === null ? pageWindow.home : pageWindow.client(session);
    };
    // As do the styles of those present in its chat.
    mountCardStyles(document, activeClient);
    mountIn(backgroundLayer, () => <BackgroundLayer element={backgroundLayer} client={activeClient} />, windowTab);

    const recentPresets = recentStore(localStorageOrNull());
    pages[PRESETS_PAGE.id] = {
        label: t('Presets'),
        icon: 'presets',
        body: () =>
            toElement(
                viewOf(PresetList, {
                    // Its list has every preset, so none needs a stop.
                    levels: [viewOf(ChatTarget, { home: pageWindow.home }), viewOf(PageLevels, { place: null })],
                    settings: (level, values) => viewOf(LevelSettings, { level, values }),
                    recent: recentPresets,
                }),
            ),
    };
    for (const tag of PAGE_TAGS)
        pages[pageIdOf(tag)] = {
            label: t(TAGS[tag]),
            icon: SETTINGS_ICONS[tag] ?? 'settings',
            body: () => {
                const { session } = useTab();
                return toElement(
                    viewOf(SettingsPage, {
                        tag,
                        chat: viewOf(ChatTarget, { home: pageWindow.home }),
                        presets: [
                            viewOf(PagePresets, { place: placeOfPage(tag), recent: recentPresets }),
                            ...(tag === 'connection' ? [viewOf(NewConnection, {})] : []),
                        ],
                        get sought() {
                            const sought = soughtSetting();
                            return sought?.session === session() ? sought : null;
                        },
                    }),
                );
            },
        };

    const [openedList, setOpenedList] = createSignal<OpenedList | null>(null);
    // Runs `show` on the history of the messages tab used last and goes to that tab. Resolves to an error message, or null.
    const inChatTab = async (show: (history: string) => ReturnType<typeof client.send>): Promise<string | null> => {
        const tab = untrack(tabs.chatTab);
        if (!tab?.title) return t('Go to a tab where this character is first.');
        const done = await show(tab.title.history);
        if (!done.ok) return done.error;
        const activated = await pageWindow.home.send('tabs.activate', { id: tab.id });
        if (!activated.ok) return activated.error;
        shown();
        return null;
    };
    const showOpening = ({ nodeId, card }: Parameters<OldPage['go']>[1]): Promise<string | null> =>
        inChatTab((history) => {
            const to = nodeId !== null ? { message: nodeId } : { greeting: { speaker: card!.character, id: card!.id } };
            return client.send('messages.show', { history, to });
        });
    // A greeting of the card by its id alone, whether or not a message stands for it in that tab's history.
    const showGreeting = (character: string, id: number): Promise<string | null> =>
        inChatTab((history) => client.send('messages.useGreeting', { history, greeting: { speaker: character, id } }));
    const swipesPorts = {
        confirmRemove: () => untrack(() => appearance.inWindow('confirm_message_delete')),
        async copy(copied: string) {
            await copyText(copied);
            notices.show({ tone: 'ok', text: text`Copied!` });
        },
    };
    const swipesHost = document.createElement('div');
    document.body.append(swipesHost);
    const swipes = swipesCompat(setOpenedList);
    const seenSwipes = createSeen(() => client.version(SWIPES_LIST_VIEW));
    mount(swipesHost, () =>
        toElement(
            viewOf(Swipes, {
                client,
                get openedList() {
                    return openedList();
                },
                old: {
                    ...swipesPorts,
                    // A card's greetings have no place in a chat.
                    cantGo: () => null,
                    remove: () => Promise.resolve(),
                    reordered: () => {},
                    async go(_place, to) {
                        const error = await showOpening(to);
                        if (error !== null) notices.failed(error);
                    },
                },
                seen: seenSwipes,
                onClose: () => setOpenedList(null),
            }),
        ),
    );

    pages[USAGE_STATS_PAGE.id] = {
        label: t('Usage stats'),
        icon: 'stats',
        body: () => toElement(viewOf(UsageStats, {})),
    };
    pages[BIN_PAGE.id] = {
        label: t('Recycle bin'),
        icon: 'delete',
        body: () =>
            toElement(
                viewOf(Bin, {
                    list: async (page) => {
                        const found = await client.send('bin.list', page);
                        if (!found.ok) throw new Error(found.error);
                        return found.outcome as BinItem[];
                    },
                }),
            ),
    };

    const worldbuilding = worldbuildingCompat(client, tabs.openPage, {
        text: entryTexts(textsInWindow),
        failed: notices.failed,
    });
    const lorebooks = () => worldbuilding.worlds()?.map(({ id, name }) => ({ id, name: name as Data })) ?? [];
    pages[WORLDBUILDING_PAGE.id] = {
        label: t('Worlds'),
        icon: 'worlds',
        body: (here) => (
            <Worldbuilding
                asked={worldbuilding.asked}
                took={worldbuilding.took}
                activationSettings={() => <WorldInfoSettings />}
                text={entryTexts(here)}
            />
        ),
    };

    const chatCardHost = document.createElement('div');
    document.body.append(chatCardHost);
    mount(chatCardHost, () => <worldbuilding.ChatCard />);

    const characterCardHost = document.createElement('div');
    document.body.append(characterCardHost);
    mount(characterCardHost, () => <CharacterHoverCard client={() => client} t={t} />);

    pages[PERSONAS_PAGE.id] = {
        label: t('Personas'),
        icon: 'personas',
        body: () => {
            const tab = useTab();
            return toElement(
                viewOf(Personas, {
                    characters: {
                        ...cardWork,
                        remove: removeCharacters,
                        listed: listCharacter,
                        edit: (character) => void openCharacterEditor(character),
                    },
                    sortOrder: viewOf(NamedSetting, { setting: 'persona/sort_order' }),
                    levels: [viewOf(ChatTarget, { home: pageWindow.home }), viewOf(PageLevels, { place: 'personas' })],
                    thumbnailSize: viewOf(NamedSetting, { setting: 'theme/thumbnail_size' }),
                    worlds: lorebooks,
                    openWorld: (world) => void worldbuilding.openLorebook(world),
                    openUsageStats: async () => {
                        const opened = await tab.openPage(USAGE_STATS_PAGE.id);
                        if ('error' in opened) return text`Not opened: ${opened.error as Data}`;
                        const shown = await opened.client.send('usageStats.open', { of: 'all' });
                        return shown.ok ? null : text`Not opened: ${shown.error as Data}`;
                    },
                }),
            );
        },
    };

    const nameStyles = nameStylesCompat(tabs.openPage);
    pages[NAME_STYLES_PAGE.id] = {
        label: t('Name Look'),
        icon: 'styles',
        body: () =>
            toElement(
                viewOf(NameStyleScreen, {
                    openEntry: (world, entry) => void worldbuilding.openEntryAt(world, entry),
                }),
            ),
    };

    pages[CHARACTER_EDITOR_PAGE.id] = {
        label: t('Character'),
        icon: 'character',
        bySubject: true,
        body: () => {
            const tab = useTab();
            const beside = useBeside();
            const ports: CharacterEditorPorts = {
                actions: { ...cardWork, remove: (character) => removeCharacters([character]) },
                askCrop: cardWork.askCrop,
                lorebooks,
                openLorebook: (book) => void worldbuilding.openLorebook(book),
                openGreetings: swipes.openGreetings,
                showGreeting,
                openNameStyle: nameStyles.open,
                begin: (character) => characters.run('states.begin', character),
                animated: backgrounds.animatedThumbnails,
                openUsageStats: async (character) => {
                    const opened = await tab.openPage(USAGE_STATS_PAGE.id);
                    if ('error' in opened) return opened.error;
                    const shown = await opened.client.send('usageStats.open', { of: 'character', character });
                    return shown.ok ? null : shown.error;
                },
                showPicture: (character, name) => void showPicture(beside, character, name),
                openLast: (character) => characters.run('character.lastPoint', character, { from: tab.id }),
                openHistory: (character) => characters.run('character.history', character, { from: tab.id }),
            };
            return toElement(viewOf(CharacterEditor, { ports, tags: { of: CharacterTags, new: DraftTags } }));
        },
    };

    pages[TAGS_PAGE.id] = {
        label: t('Tags'),
        icon: 'tags',
        body: () =>
            toElement(
                viewOf(TagManager, {
                    openNameStyle: async (thing) => {
                        const why = await nameStyles.open(thing);
                        if (why !== null) throw text`Not opened: ${why as Data}`;
                    },
                }),
            ),
    };

    pages[HELP_PAGE.id] = {
        label: t('Help'),
        icon: 'help',
        body: () => toElement(viewOf(Help, {})),
    };

    pages[KEYS_PAGE.id] = {
        label: t('Keyboard Shortcuts'),
        icon: 'keys',
        body: () => (
            <div
                class="keys-page keyBindings"
                ref={(panel: HTMLDivElement) => onCleanup(surfaces.keySettings(panel))}
            />
        ),
    };

    const backups = backupPorts(session.headers, session.account);
    pages[BACKUPS_PAGE.id] = {
        label: t('Backups'),
        icon: 'save',
        body: () => toElement(viewOf(Backups, { ports: backups })),
    };

    const opening = chatOpening({
        home: pageWindow.home,
        client,
        open: tabs.open,
        shown,
        failed: notices.failed,
    });
    const deleteCharacters = characterDeletion({
        client,
        ask: askKit,
        place() {
            const page = untrack(drawnChats.active);
            if (page === null) return async () => {};
            const { history, at } = page.line;
            const end = untrack(at);
            return () => tabs.open(history, { at: end });
        },
    });
    const historyOf = async (character: string, { from, ...how }: OpenedHow = {}) => {
        const opened = await openPage(RECENT_HISTORY_PAGE.id, from ?? activeTab(), how);
        if ('error' in opened) return opened.error;
        const shown = await opened.client.send('recentHistory.open', { of: 'all', search: '', character });
        return shown.ok ? null : shown.error;
    };
    const characters = characterActions(opening, historyOf, deleteCharacters);
    const lists = characterLists({
        home: pageWindow.home,
        client,
        notices,
        t: (words) => t(words as string),
        ask: askKit,
        openMenu: surfaces.openMenu,
        animated: backgrounds.animatedThumbnails,
        heldOpen,
        edit: openCharacterEditor,
        create: newCharacter,
        actions: characters,
        openTags: () => void openTags(),
        openList: async () => {
            const opened = await tabs.openPageFromShown(CHARACTERS_PAGE.id);
            return 'error' in opened ? opened : { session: opened.session };
        },
    });
    const cardWork = createCardWork({
        client,
        notices,
        ask: askKit,
        imports: lists.imports,
        openUrl: (url) => void window.open(url, '_blank', 'noopener'),
        exportCard: cardExport(session.headers),
    });
    const removeCharacters = async (chosen: readonly string[]) => {
        const why = await deleteCharacters(chosen);
        if (why !== null) throw text`Not deleted: ${why as Data}`;
    };
    pages[CHARACTERS_PAGE.id] = { label: t('Characters'), icon: 'characters', body: lists.page };
    const recentHistoryOld = (from: () => string | null): RecentHistoryOldPage => ({
        animatedThumbnails: backgrounds.animatedThumbnails,
        go: (chat, nodeId, where) =>
            tabs.open(chat.history, { at: nodeId, preview: where === 'here', new: where === 'newTab', from: from() }),
    });

    const launcher = (from: () => string | null) => {
        const openFrom: Tab['openPage'] = (page, how) => openPage(page, from(), how);
        return viewOf(Launcher, {
            old: recentHistoryOld(from),
            lastPoint: (character) => characters.run('character.lastPoint', character, { from: from() }),
            start: (character) => characters.run('states.begin', character, { from: from() }),
            importMessages: (character) => characters.run('character.importMessages', character, { from: from() }),
            openPage: async (page, where) => {
                const opened = await openFrom(page, where === 'newTab' ? { new: true } : {});
                return 'error' in opened ? opened.error : null;
            },
            openHistory: () => openRecentHistory(openFrom),
        });
    };

    const activeTab = () => tabs.active()?.id ?? null;
    const drawnChats = chatPages(activeTab);
    const unconfirmed = openUnconfirmed(localStorageOrNull(), session.account);
    const ChatTab = () => {
        const { id, client: tabClient } = useTab();
        const beside = useBeside();
        const mediaShowing = appearance.textsIn(tabClient);
        const ports = chatPorts({
            animated: backgrounds.animatedThumbnails,
            openEntryAt: (book, entry) => void worldbuilding.openEntryAt(book, entry),
            lorebooks,
            editCharacter: (character, played = false) =>
                played ? openPlayed(character) : openCharacterEditor(character, { permanent: true }),
            showPicture: (character, name, thumbnail) => void showPicture(beside, character, name, thumbnail),
            mediaAllowed: mediaShowing.mediaAllowed,
            swipes: { old: swipesPorts, seen: seenSwipes },
            unconfirmed,
            openSetting: (setting) => {
                openSetting(pageIdOf(SETTINGS[setting]!.tags![0] as PageTag), setting);
            },
            isTabOpen: (tab) => tabs.view()?.tabs.some((each) => each.id === tab) === true,
        });
        return toElement(viewOf(Chat, { ports, attach: drawnChats.attach(id), nowhere: () => launcher(() => id) }));
    };
    commands.register(chatCommands({ active: drawnChats.active, activeTab, sendsOnEnter, t }), {
        capture: true,
    });
    commands.register(
        characterCommands({
            actions: characters,
            inUse: () => characterInUse(drawnChats.active()),
            nameOf: (character) => (drawnChats.active()?.line.speaker(character)?.name ?? null) as Data | null,
            failed: notices.failed,
            t,
        }),
    );

    pages[RECENT_HISTORY_PAGE.id] = {
        label: t('Recent history'),
        icon: 'history',
        body: () => {
            const { id } = useTab();
            return toElement(
                viewOf(RecentHistory, {
                    old: recentHistoryOld(() => id),
                    importMessages: (character) =>
                        characters.run('character.importMessages', character, { from: id, new: true }),
                }),
            );
        },
    };
    const openRecentHistory = (open: Tab['openPage']) => {
        void open(RECENT_HISTORY_PAGE.id).then((opened) => {
            if ('error' in opened) notices.failed(opened.error);
        });
    };

    commands.register([
        {
            id: 'language.choose',
            label: `${t('UI Language')}…`,
            category: t('General'),
            icon: iconClass('settings'),
            page: { tag: 'appearance' },
            run: () =>
                void askKit<null>((answer) => viewOf(LanguageChoice, { translation, onClose: () => answer(null) })),
        },
    ]);

    // Where nobody is in use to import with, the page asks whom.
    commands.register([
        {
            id: 'messages.import',
            label: t('Import History…'),
            category: t('Messages'),
            icon: iconClass('page'),
            when: () => characterInUse(drawnChats.active()) === null,
            run: () => openRecentHistory(tabs.openPage),
        },
    ]);

    // A settings page named as another page is says which it is.
    for (const tag of PAGE_TAGS) {
        const page = pages[pageIdOf(tag)]!;
        if (Object.values(pages).some((other) => other !== page && other.label === page.label))
            page.label = t(text`${page.label as Data} Settings`);
    }
    const ofTab = shownActions({
        characters,
        edit: (character) => openCharacterEditor(character, { permanent: true }),
        failed: notices.failed,
        t,
    });
    const tabsView = tabsModel({
        client: pageWindow.home,
        old: { shown, failed: notices.failed },
        pages,
        t,
        shownActions: ofTab,
        openMenu: surfaces.openMenu,
        listTabs: surfaces.openTabs,
    });
    commands.register(tabsView.commands());
    commands.register(tabsView.pageCommands());
    const sidebar = sidebarCollapse(localStorageOrNull(), document.documentElement);
    const isNarrow = narrowWindow();
    commands.register([
        {
            id: 'sidebar.toggle',
            label: t('Toggle Sidebar'),
            category: t('General'),
            icon: iconClass('menu'),
            when: () => !untrack(isNarrow),
            run: () => sidebar.set(!untrack(sidebar.collapsed)),
        },
    ]);
    const presentInTab = () => tabs.chatTab()?.title?.people.map(({ id }) => id) ?? null;
    const wentTo = (opening: Promise<string | null>) => {
        void opening.then((why) => {
            if (why !== null) notices.failed(why);
        });
    };
    const openedAs = (where: Where) => ({ preview: where === 'here', new: where === 'newTab', from: activeTab() });
    const goLast = (character: string, where: Where) => {
        wentTo(characters.run('character.lastPoint', character, openedAs(where)));
    };
    const rail = document.createElement('div');
    rail.id = 'rail';
    document.body.append(rail);
    mountIn(
        rail,
        () => (
            <Rail
                model={tabsView}
                commands={commands}
                ids={RAIL_PAGES.map((page) => `page.open.${page}`)}
                end={['palette.open']}
                label={t('Pages')}
                collapsed={sidebar.collapsed()}
                onCollapse={sidebar.set}
                words={{ collapse: t('Collapse Sidebar'), expand: t('Expand Sidebar'), short: t('Collapse') }}
                recent={
                    <Show when={!isNarrow()}>
                        <RecentCharacters
                            home={pageWindow.home}
                            present={presentInTab}
                            collapsed={sidebar.collapsed()}
                            animated={backgrounds.animatedThumbnails}
                            locale={kit.locale}
                            goLast={goLast}
                            goLine={(line, where) =>
                                wentTo(tabs.open(line.history, { at: line.at, ...openedAs(where) }))
                            }
                            t={t}
                        />
                    </Show>
                }
            />
        ),
        windowTab,
    );
    mountIn(
        tabStrip,
        () => {
            createEffect(
                () => tabs.active()?.kind ?? 'new',
                (kind: TabKind) => {
                    for (const each of ['new', 'chat', 'page'] as const)
                        main.classList.toggle(`tab-shows-${each}`, kind === each);
                },
            );
            return (
                <Layout
                    model={tabsView}
                    animated={backgrounds.animatedThumbnails}
                    pages={Object.fromEntries(
                        Object.entries(pages).map(([id, page]) => [id, () => <InTab page={page.body} />]),
                    )}
                    window={pageWindow}
                    openPage={openPage}
                    launcher={(from) => toElement(launcher(from))}
                    chat={() => <InTab page={() => <ChatTab />} />}
                    drawn={appearance.dress}
                    corner={surfaces.paletteField}
                    inSight={(shown) =>
                        tabDialogs.inSight(
                            new Set(shown.flatMap((tab) => (tab.kind === 'chat' ? [tab.id, oldDialogs] : [tab.id]))),
                        )
                    }
                />
            );
        },
        windowTab,
    );
    const hasWindow = session.listen({
        fresh: () => void pageWindow.reconnected(),
        receive: (message) => {
            if (message.type === 'views') pageWindow.receive(message as ViewPush);
        },
    });
    if (hasWindow) void pageWindow.reconnected();

    const presetsView = client.view<PresetsView>(PRESETS_VIEW);
    const actingHeaders = () => session.headers(untrack(acting));
    const post = poster(actingHeaders);
    const connection: ConnectionPorts = {
        post,
        notices,
        ask: askKit,
        value: (setting) => untrack(settings)?.values[setting],
        backend: () => untrack(settings)?.api.backend ?? '',
        setValue: async (setting, value) => {
            const level = untrack(settings)?.range.to ?? 'default';
            return (await client.send('settings.set', { setting, level, value })).ok;
        },
        refresh: async () => (await client.send('settings.live.recheck', { force: true })).ok,
        answer: () => {
            const status = untrack(live)?.status?.status;
            return status?.state === 'ok' ? status.answer : null;
        },
    };
    const devices = devicePorts(post);
    const importUpstreamPrompts = upstreamPromptsImport({ view: window, post, notices });
    commands.register(
        connectionCommands({
            t,
            connection,
            headers: actingHeaders,
            // What the file can't hold is said.
            exportPrompts: async () => {
                const answer = await client.send('presets.upstream.export', { kinds: ['openai'] });
                if (!answer.ok) {
                    notices.failed(answer.error);
                    return;
                }
                const { name, ...file } = (exportedFiles(answer.outcome)['openai'] ?? {}) as { name?: string };
                download(
                    `${name === undefined || name === '' ? t('Prompts') : name}.json`,
                    JSON.stringify(file, null, 4),
                    'application/json',
                );
                const warnings = importWarnings(answer.outcome);
                if (warnings.length > 0)
                    notices.show({
                        tone: 'warning',
                        lasting: true,
                        text: text`Not in the file: ${warnings.join('\n') as Data}`,
                    });
            },
            openDevices: () =>
                void askKit<null>((answer) =>
                    viewOf(DeviceList, { ports: devices, own: device, onClose: () => answer(null) }),
                ),
            openDebug: () =>
                void askKit<null>((answer) =>
                    viewOf(DebugMenu, {
                        ports: { post, replyTo: (prompt) => replyTo(prompt, post, actingHeaders) },
                        onClose: () => answer(null),
                    }),
                ),
        }),
    );

    watchServerBuild(window, notices);
    watchTabUse(
        window,
        () =>
            // oxlint-disable-next-line no-restricted-globals -- must outlive the page, which the connection doesn't
            void fetch('/api/tab/used', { method: 'POST', headers: session.headers(), keepalive: true }).catch(
                () => {},
            ),
    );
    applyBrowserFixes(document);
    // Message text is drawn in this weight, which no element of the start page uses: loaded late, it moves the first
    // text drawn.
    void document.fonts.load('500 1em "Noto Sans"').catch(() => {});
    followNumberWheel(document);
    followClassButtons(document, focusActions.attach);
    followFocusStyles(document);
    const said = (what: string) => (error: unknown) => {
        console.error(`${what} failed:`, error);
    };
    void takeOpenRouterKey(connection);
    offerDevice({ ports: devices, own: device, notices, ask: askKit }).catch(said('The device check'));
    importUpstreamPrompts().catch(said('The import of upstream itemized prompts'));
    welcomeAtFirstRun({
        post,
        ask: askKit,
        importCharacters: () => void lists.importFromUrls(),
        nameUser: async (name) => {
            const named = await client.send('personas.nameUser', { name });
            if (!named.ok) notices.failed(named.error);
        },
    }).catch(said('The welcome'));

    return {
        importUpstreamPrompts,
        headers: actingHeaders,
        acting: () => untrack(acting),
        tabs: {
            open: tabs.open,
            // Opens `page` from the active tab. Resolves to its tab's session, or an error.
            openPage: async (page: string): Promise<{ session: string } | { error: string }> => {
                const opened = await tabs.openPageFromShown(page);
                return 'error' in opened ? opened : { session: opened.session };
            },
            // Activates tab `id`. Resolves to an error message, or null.
            activate: async (id: string): Promise<string | null> => {
                const shown = await pageWindow.home.send('tabs.activate', { id });
                if (!shown.ok) return shown.error;
                closePopovers();
                return null;
            },
        },
        commands: {
            register: commands.register,
            all: commands.all,
            displayedKeys: commands.displayedKeys,
            watch: commands.watch,
            available: commands.available,
            conflicts: commands.conflicts,
            openMenu: (anchor: Anchor, list: readonly Command[]) => {
                surfaces.openMenu(anchor, list);
            },
            openPalette: () => {
                surfaces.palette.set(true);
            },
            overrides: commands.overrides,
            attachActions: focusActions.attach,
        },
        backgrounds,
        characterEditor: {
            // `openCharacterEditor`, permanent if `heldOpen(event)`. Resolves to an error message, or null.
            open: (character: string, event?: Event, greeting?: { id: number; hash: number }) =>
                openCharacterEditor(character, { permanent: heldOpen(event), ...(greeting ? { greeting } : {}) }),
        },
        characterActions: characters.run,
        personas: personasCompat(client),
        presets: {
            all: () => untrack(presetsView)?.all ?? [],
            // The tab's settings as upstream's preset files of `kinds`, with what the files can't hold.
            exportUpstream: async (kinds: UpstreamKind[]) => {
                const answer = await client.send('presets.upstream.export', { kinds });
                if (!answer.ok) throw new Error(answer.error);
                return { files: exportedFiles(answer.outcome), warnings: importWarnings(answer.outcome) };
            },
        },
        characterLists: { importFromUrls: lists.importFromUrls },
        swipes,
        worldbuilding,
        help: {
            // Shows help topic `name` in the help tab. Resolves to an error message, or null.
            open: (name: string) => showInPage(HELP_PAGE.id, 'help.open', { name }),
        },
        recentHistory: {
            open: () => {
                openRecentHistory(tabs.openPage);
            },
        },
        names: {
            element: nameElement,
            inline: inlineName,
            set: nameStyleSheet.set,
            add: nameStyleSheet.add,
            drop: nameStyleSheet.drop,
        },
        nameStyles: {
            ...nameStyles,
            setDeclarations: async (
                level: { theme: true } | { thing: string },
                state: NameStyleState,
                set: Declaration[],
                reset: string[],
            ): Promise<string | null> => {
                const declarationsChange = await client.send('nameStyles.setDeclarations', {
                    level,
                    state,
                    set,
                    reset,
                });
                return declarationsChange.ok ? null : declarationsChange.error;
            },
        },
        settings: {
            // The settings view of the window's range; undefined until read.
            shown: () => untrack(settings),
            // The connection status now; undefined until read.
            connection: (): ConnectionStatus | undefined => untrack(live)?.status?.status,
            // The value of `setting`, as the window's range resolves it; undefined until read.
            value: (setting: string): unknown => untrack(settings)?.values[setting],
            // The connected backend's name, '' if none.
            backend: (): string => untrack(settings)?.api.backend ?? '',
            // Sets it at the top of the window's range. Resolves to whether the server took it.
            setValue: connection.setValue,
            // Checks the connection again, past every source's cache. Resolves to whether the server took the request.
            refreshConnection: connection.refresh,
            // Calls `run` with the connection status now and whenever it changes; undefined until read.
            followConnection(run: (status: ConnectionStatus | undefined) => void) {
                createRoot(() => {
                    const status = createMemo(() => {
                        const current = live()?.status?.status;
                        return current === undefined ? undefined : JSON.stringify(current);
                    });
                    createEffect(status, (json) => {
                        run(json === undefined ? undefined : (JSON.parse(json) as ConnectionStatus));
                    });
                });
            },
            // What the window's settings come to over all levels, for old code that puts them into effect itself.
            applied: <Name extends AppliedName>(name: Name): AppliedSettings[Name] =>
                untrack(() => appearance.inWindow(name)),
            followApplied<Name extends AppliedName>(name: Name, run: (value: AppliedSettings[Name]) => void) {
                createRoot(() => createEffect(() => appearance.inWindow(name), run));
            },
            followStill(run: (still: boolean) => void) {
                createRoot(() => createEffect(appearance.isStill, run));
            },
        },
    };
}

export type NewUi = ReturnType<typeof start>;
