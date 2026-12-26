import { TagManager, createManager, DeleteTag, Maintenance, AssignTags, FindTag, createAssigned } from '@st/tags/page';
import type {
    ManagerPorts,
    ManagerView,
    TagName,
    DeleteAnswer,
    DeletePorts,
    MaintenanceView,
    InputPorts,
    AssignedPorts,
    TagSuggestion,
} from '@st/tags/page';
import { PAGE as TAGS_PAGE } from '@st/tags/protocol';
import { createEffect, createRoot, createSignal, onCleanup, untrack } from 'solid-js';
import type { Connected } from './connect.tsx';
import { TextBox, createTextBox } from '@st/page/text-box';
import type { TextBoxPorts } from '@st/page/text-box';
import { EditorLayer } from '@st/page/editor-layer';
import { ExpandedText } from '@st/page/expanded-text';
import { DialogSurface, parkTabDialogs } from '@st/page/dialog';
import {
    BulkControls,
    BulkTags,
    createBulkTags,
    createCharacterActions,
    actionMenu,
    BrowserRows,
    BrowserPagination,
    createBrowser,
    Search,
    SortPicker,
    SavedViews,
    TagFilters,
    FolderBreadcrumbs,
    FolderLocation,
    createControls,
    elementId,
} from '@st/character-browser/page';
import type {
    OldPage as CharacterBrowserOldPage,
    ControlPorts,
    ActionPorts,
    BulkTagPorts,
    BulkTagView,
    BulkItem,
    MenuRow,
} from '@st/character-browser/page';
import { localStorageOrNull, presetsCompat, recentStore } from '@st/presets/drawer';
import { PagePresets, PresetList } from '@st/presets/page';
import { KitProvider, iconClass, toElement, viewOf } from '@st/kit/host';
import type { View } from '@st/kit';
import { KitRoot, editorOf, kitOf } from './kit-root.tsx';
import { settingFinder } from './setting-finder.ts';
import { PAGE as PRESETS_PAGE } from '@st/presets/protocol';
import type { ViewPush } from '@st/protocol';

export type { ViewPush } from '@st/protocol';
export { connect } from './connect.tsx';
export type { Connected } from './connect.tsx';
export { SERVER_OWNED } from '@st/settings/drawer';
// For the old page's editor of macro colors.
export { DEFAULT_MACRO_COLORS, MACRO_COLOR_SCHEMES, macroColorsOf, macroHues } from '@st/settings/macro-colors';
export { TRIGGER_MARK_CLASS, TRIGGER_MARK_EARLIER_CLASS } from '@st/protocol/name-styles';
import { createWindow } from '@st/page/client';
import type { Client } from '@st/page/client';
import { Bin } from '@st/bin/page';
import { ERASED_VIEW, PAGE as BIN_PAGE } from '@st/bin/protocol';
import type { ErasedView, Item as BinItem } from '@st/bin/protocol';
import { openDeviceStorage } from '@st/page/device-storage';
import { openUnconfirmed } from '@st/page/unconfirmed';
import { createCommands } from '@st/page/commands';
import type { BindingStorage, Command } from '@st/page/commands';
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
import { AnimationOption, BackgroundLayer } from '@st/backgrounds/drawer';
import { Backgrounds, backgroundsCompat } from '@st/backgrounds/page';
import { PAGE as BACKGROUNDS_PAGE } from '@st/backgrounds/protocol';
import {
    CcContext,
    CcOptions,
    CcSamplers,
    CcUtility,
    CommonLengths,
    LevelSlider,
    TgCfg,
    TgSamplers,
    TgTop,
    WorldInfoSettings,
    settingsCompat,
} from '@st/settings/drawer';
import type { Support } from '@st/settings/drawer';
import { LevelSettings, NamedSetting, PageLevels, SettingsPage } from '@st/settings/page';
import type { Sought } from '@st/settings/page';
import { PAGE_TAGS, TAGS, VIEW as SETTINGS_VIEW, pageIdOf, placeOfPage } from '@st/settings/protocol';
import type { SettingsView } from '@st/settings/protocol';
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
import type { OldDeletion } from './character-deletion.tsx';
import { chatCommands, chatOpening, chatPages, chatPorts, quietReply } from './chats.ts';
import type { OldChats } from './chats.ts';
import { mountCardStyles } from './card-styles.ts';
import { copyText } from './copy.ts';
import { createAppearance, drawingKey } from './appearance.ts';
import type { TextShowing } from './appearance.ts';
import { createSeen } from './swipes-seen.ts';
import { createTexts } from '@st/texts/page';
import type { TextsIn } from '@st/texts/page';
import { UsageStats } from '@st/usage-stats/page';
import { PAGE as USAGE_STATS_PAGE } from '@st/usage-stats/protocol';
import { Characters } from '@st/characters/page';
import type { OldPage as CharactersOldPage } from '@st/characters/page';
import { PAGE as CHARACTERS_PAGE } from '@st/characters/protocol';
import type { List } from '@st/characters/protocol';
import { CharacterEditor } from '@st/character-editor/page';
import type { FieldTab, OldPage as CharacterEditorOldPage } from '@st/character-editor/page';
import { PAGE as CHARACTER_EDITOR_PAGE, subjectKey as characterSubject } from '@st/character-editor/protocol';
import { Help } from '@st/help/page';
import { PAGE as HELP_PAGE } from '@st/help/protocol';
import { Launcher, RecentHistory } from '@st/recent-history/page';
import type { OldPage as RecentHistoryOldPage } from '@st/recent-history/page';
import { PAGE as RECENT_HISTORY_PAGE } from '@st/recent-history/protocol';
import { Layout, Rail, pageOpener, tabsCompat, tabsModel } from '@st/tabs/page';
import { ChatTarget } from '@st/tabs/page-kit';
import type { OldPage as TabsOldPage, PageLabel } from '@st/tabs/page';
import type { Kind as TabKind } from '@st/tabs/protocol';
import { NameStyleScreen, nameStylesCompat } from '@st/name-styles/page';
import { PAGE as NAME_STYLES_PAGE } from '@st/name-styles/protocol';
import { Personas, personasCompat } from '@st/personas/page';
import type { OldPage as PersonasOldPage } from '@st/personas/page';
import { PAGE as PERSONAS_PAGE } from '@st/personas/protocol';
import { Worldbuilding, worldbuildingCompat } from '@st/worldbuilding/page';
import type { TextPorts } from '@st/worldbuilding/page';
import { PAGE as WORLDBUILDING_PAGE } from '@st/worldbuilding/protocol';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';

// Host elements for a character list and the old-page ports it calls. `bulk` is absent for a list without bulk
// selection; `bulkActions` replace the character list's defaults. `pageSizes`: offered page sizes and the control's label.
export type CharacterListHosts = {
    bulk?: HTMLElement;
    bulkActions?: BulkItem[];
    pageSizes?: { sizes: number[]; label: string };
    actions: ActionPorts;
    rows: HTMLElement;
    pagination: HTMLElement;
    search: HTMLElement;
    sort: HTMLElement;
    saved: HTMLElement;
    tagFilters: HTMLElement;
    folderBreadcrumbs: HTMLElement;
    old: CharacterBrowserOldPage;
    controls: ControlPorts;
};

export type StartOptions = {
    tagManager: {
        // Fills the tag manager page while it is drawn: `show` now and after each change, until `stop`.
        attach(show: (view: ManagerView) => void): { ports: ManagerPorts; stop(): void };
    };
    chats: OldChats;
    characterDeletion: OldDeletion;
    tabs: Pick<TabsOldPage, 'shown'> & {
        // The session's tab was closed.
        released(session: string): void;
    };
    characters: CharactersOldPage;
    characterEditor: Omit<CharacterEditorOldPage, 'fieldTab' | 'openUsageStats' | 'openHistory' | 'animated'> & {
        // The field tab setting of the tab whose session is `session`.
        fieldTab(session: string): FieldTab;
        // Tags of character `avatar` on its editor page. Calls `show` now and after each change.
        tags(
            avatar: string,
            show: (view: Parameters<ReturnType<typeof createAssigned>['show']>[0]) => void,
        ): { input: InputPorts; tags: AssignedPorts; stop(): void };
        // Tags of an unsaved character, held by the caller (`read`/`write` tag ids, `readUses`/`writeUses` their
        // switched uses). Calls `show` now, after each change, and on `refresh` (for when a read returns other values).
        newTags(
            read: () => string[],
            write: (ids: string[]) => void,
            show: (view: Parameters<ReturnType<typeof createAssigned>['show']>[0]) => void,
            readUses: () => Record<string, boolean>,
            writeUses: (uses: Record<string, boolean>) => void,
        ): { input: InputPorts; tags: AssignedPorts; refresh(): void; stop(): void };
    };
    personas: Omit<PersonasOldPage, 'post'>;
    containers: {
        backgroundLayer: HTMLElement;
        backgroundAnimation: HTMLElement;
        settingsLevels: HTMLElement;
        ccContext: HTMLElement;
        ccSamplers: HTMLElement;
        ccUtility: HTMLElement;
        ccOptions: HTMLElement;
        commonLengths: HTMLElement;
        tgTop: HTMLElement;
        tgSamplers: HTMLElement;
        tgCfg: HTMLElement;
        // `main` gets class `tab-shows-<kind>` for the active tab's kind; tab groups draw in `tabStrip`. `home` and
        // `pageTabs` are the old launcher and page-tab hosts, both hidden.
        main: HTMLElement;
        tabStrip: HTMLElement;
        home: HTMLElement;
        pageTabs: HTMLElement;
    };
};

// Rail pages, in display order.
const RAIL_PAGES = [
    CHARACTERS_PAGE.id,
    WORLDBUILDING_PAGE.id,
    PERSONAS_PAGE.id,
    BACKGROUNDS_PAGE.id,
    RECENT_HISTORY_PAGE.id,
    USAGE_STATS_PAGE.id,
    NAME_STYLES_PAGE.id,
    BIN_PAGE.id,
    HELP_PAGE.id,
];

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
export function start({ session, notices, translation, placeNotices }: Connected, options: StartOptions) {
    const { t } = translation;
    // Owner id for the old page's dialogs; they belong to whichever tab is the chat tab.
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
    const shown = () => {
        options.tabs.shown();
    };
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
    const tokens = applyTokens(client, root, (property) => getComputedStyle(root).getPropertyValue(property));
    const appearance = createAppearance({
        document,
        client,
        tokens,
        background: options.containers.backgroundLayer,
        placeNotices,
    });
    // Like the character list, images follow the animated-thumbnails setting as resolved for old code's tab.
    const backgrounds = backgroundsCompat(client);
    const commands = createCommands();
    const settings = client.view<SettingsView>(SETTINGS_VIEW);
    const sendsOnEnter = () => {
        const choice = untrack(settings)?.values['send_on_enter'];
        if (choice === 'enabled' || choice === 'disabled') return choice === 'enabled';
        // Where a keyboard on the screen has no other key for a new line.
        return !matchMedia('(pointer: coarse)').matches;
    };
    const focusActions = createFocusActions(commands, t);
    const [soughtSetting, setSoughtSetting] = createSignal<(Sought & { session: string }) | null>(null);
    const surfaces = commandSurfaces({
        commands,
        focusActions,
        t,
        found: settingFinder({
            client,
            editorOf,
            t,
            open: (page, setting) =>
                void tabs.openPageFromShown(page).then((opened) => {
                    if ('error' in opened) notices.failed(opened.error);
                    else setSoughtSetting({ session: opened.session, setting });
                }),
        }),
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
        const here = texts.at(textsOf(client, appliedSettings(client), appearance.textsIn(client)));
        return <KitProvider value={{ ...kit, ...here.kit }}>{props.page(here)}</KitProvider>;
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
    // Opens `page` from the old page's tab and sends it `type`/`payload`. Resolves to an error message, or null.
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
        const fieldTab = options.characterEditor.fieldTab(opened.session);
        await fieldTab.refresh();
        fieldTab.set('greeting');
        const paged = await opened.client.send('characterEditor.showGreeting', { ...greeting, order: Date.now() });
        return paged.ok ? null : paged.error;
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
    // Ctrl, Alt, Cmd or middle click opens a permanent tab.
    const heldOpen = (event: Event | undefined) =>
        (event instanceof MouseEvent || event instanceof KeyboardEvent) &&
        (event.ctrlKey || event.altKey || event.metaKey || (event instanceof MouseEvent && event.button === 1));

    const presets = presetsCompat(client);
    // `Tab` for a surface drawn outside a page tab's body but acting in its session.
    const sessionTab = (session: string): Tab => ({
        id: `session:${session}`,
        session: () => session,
        client: pageWindow.client(session),
        active: () => tabs.active()?.session === session,
        openPage: tabs.openPage,
    });
    // Regions of mounted character lists, and the one last pressed or focused in. Bulk-action lists share command
    // ids; a command applies to the focused list, else the last used visible one, else the first visible one.
    const listRegions: HTMLElement[] = [];
    let usedList: HTMLElement | null = null;
    const noteUsedList = (event: Event) => {
        const target = event.target;
        if (target instanceof Node) usedList = listRegions.find((region) => region.contains(target)) ?? usedList;
    };
    document.addEventListener('pointerdown', noteUsedList, true);
    document.addEventListener('focusin', noteUsedList, true);
    const regionShown = (region: HTMLElement) =>
        region.isConnected && region.checkVisibility({ visibilityProperty: true });
    const activeList = () => {
        const focused = document.activeElement;
        const holding = focused
            ? listRegions.find((region) => region.contains(focused) && regionShown(region))
            : undefined;
        if (holding) return holding;
        if (usedList && listRegions.includes(usedList) && regionShown(usedList)) return usedList;
        return listRegions.find(regionShown) ?? null;
    };
    // Mounts a character list into `hosts` in `tab`. `idPrefix` prefixes the controls' element ids; `region` contains
    // the whole list (default: the rows' parent).
    const mountCharacterList = (
        hosts: CharacterListHosts,
        tab: Tab,
        { idPrefix, region: given }: { idPrefix?: string | undefined; region?: HTMLElement | undefined } = {},
    ) => {
        const region = given ?? hosts.rows.parentElement ?? hosts.rows;
        const browser = createBrowser();
        const controls = createControls();
        const ports = hosts.controls;
        const inTab = (container: HTMLElement, surface: () => JSX.Element) => mountIn(container, surface, tab);
        const disposers = [
            inTab(hosts.search, () => <Search controls={controls} old={ports} idPrefix={idPrefix} />),
            inTab(hosts.sort, () => <SortPicker controls={controls} old={ports} idPrefix={idPrefix} />),
            inTab(hosts.saved, () => <SavedViews controls={controls} old={ports} idPrefix={idPrefix} />),
            inTab(hosts.tagFilters, () => <TagFilters controls={controls} old={ports} idPrefix={idPrefix} />),
        ];
        listRegions.push(region);
        disposers.push(() => {
            listRegions.splice(listRegions.indexOf(region), 1);
            if (usedList === region) usedList = null;
        });
        const actions = createCharacterActions();
        const bulkCommands = actionMenu(actions, hosts.actions, t, {
            items: hosts.bulkActions,
            applies: () => activeList() === region,
        });
        if (hosts.bulk) disposers.push(commands.register(bulkCommands));
        // A row's menu acts on its own list, regardless of `activeList()`.
        const menuCommands = actionMenu(actions, hosts.actions, t, { items: hosts.bulkActions });
        const rowActions = {
            state: actions,
            old: hosts.actions,
            menu: (anchor: Anchor, row?: MenuRow) => {
                if (!row) {
                    surfaces.openMenu(anchor, menuCommands);
                    return;
                }
                const edit: Command = {
                    id: 'characters.edit',
                    label: t('Edit'),
                    category: t('Characters'),
                    icon: 'fa-user-pen',
                    run: (event) => {
                        row.leave();
                        void openCharacterEditor(row.character, { permanent: heldOpen(event) }).then((error) => {
                            if (error !== null) notices.failed(error);
                        });
                    },
                };
                // Deleting is among the bulk actions.
                const going = characters.all
                    .filter(({ id }) => id !== 'character.delete')
                    .map(({ id, label, icon, run }): Command => ({
                        id,
                        label: t(label),
                        category: t('Characters'),
                        icon: iconClass(icon),
                        run: (event) => {
                            row.leave();
                            void run([row.character], { preview: !heldOpen(event) }).then((error) => {
                                if (error !== null) notices.failed(error);
                            });
                        },
                    }));
                const first = menuCommands[0];
                surfaces.openMenu(anchor, [edit, ...going, ...menuCommands], new Set(first ? [first.id] : []));
            },
        };
        const Rows = (props: { host?: HTMLElement }) => (
            <BrowserRows browser={browser} actions={rowActions} host={props.host} />
        );
        const Pagination = (props: { id: string }) => (
            <BrowserPagination
                browser={browser}
                old={hosts.old}
                id={props.id}
                label={hosts.pageSizes?.label}
                sizes={hosts.pageSizes?.sizes}
            />
        );
        disposers.push(
            inTab(hosts.folderBreadcrumbs, () => (
                <>
                    <FolderLocation browser={browser} old={hosts.old} actions={rowActions} list={hosts.rows} />
                    <FolderBreadcrumbs controls={controls} old={ports} />
                </>
            )),
            inTab(hosts.rows, () => <Rows host={hosts.rows} />),
            inTab(hosts.pagination, () => <Pagination id={elementId(idPrefix, 'character-page-size')} />),
        );
        const bulkHost = hosts.bulk;
        if (bulkHost) {
            disposers.push(
                inTab(bulkHost, () => <BulkControls {...rowActions} idPrefix={idPrefix} items={hosts.bulkActions} />),
            );
        }
        return {
            ...browser,
            controls,
            actions,
            // Exposed for redrawing elsewhere (the group members' popout); copies share this list's page state.
            Rows,
            Pagination,
            bulkTags(view: BulkTagView, old: BulkTagPorts) {
                const host = document.createElement('div');
                document.body.append(host);
                const state = createBulkTags();
                state.show(view);
                const dispose = inTab(host, () => (
                    <BulkTags
                        state={state}
                        idPrefix={idPrefix}
                        old={old}
                        // Old code's tag names are user content.
                        input={() =>
                            toElement(
                                viewOf(FindTag, {
                                    input: {
                                        search: (term) => old.input.search(term) as Promise<TagSuggestion[]>,
                                        choose: (name) => old.input.choose(name),
                                    },
                                }),
                            )
                        }
                    />
                ));
                return {
                    show: state.show,
                    close() {
                        dispose();
                        host.remove();
                    },
                };
            },
            dispose() {
                for (const each of disposers) each();
            },
        };
    };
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
    const { backgroundLayer, backgroundAnimation } = options.containers;
    pages[BACKGROUNDS_PAGE.id] = {
        label: t('Backgrounds'),
        icon: 'backgrounds',
        body: () =>
            toElement(
                viewOf(Backgrounds, {
                    quietPrompt: quietReply(useTab().client, options.chats),
                    prepare: videoAsImage,
                    levels: [viewOf(ChatTarget, { home: pageWindow.home }), viewOf(PageLevels, {})],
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
    mount(backgroundAnimation, () => <AnimationOption />);

    const { settingsLevels, ccContext, ccSamplers, ccUtility, ccOptions, tgTop, tgSamplers, tgCfg, commonLengths } =
        options.containers;
    const [support, setSupport] = createSignal<Support>({
        functionCalling: false,
        image: false,
        video: false,
        audio: false,
    });
    mount(settingsLevels, () => (
        <>
            <LevelSlider />
            <button
                type="button"
                class="menu_button menu_button_icon settings_open_presets"
                onClick={() => void tabs.openPage(PRESETS_PAGE.id)}
            >
                <i class="fa-solid fa-sliders" aria-hidden="true" />
                <span>{t('Presets')}</span>
            </button>
        </>
    ));
    const recentPresets = recentStore(localStorageOrNull());
    pages[PRESETS_PAGE.id] = {
        label: t('Presets'),
        icon: 'presets',
        body: () =>
            toElement(
                viewOf(PresetList, {
                    levels: [viewOf(ChatTarget, { home: pageWindow.home }), viewOf(PageLevels, {})],
                    settings: (level, values) => viewOf(LevelSettings, { level, values }),
                    recent: recentPresets,
                }),
            ),
    };
    for (const tag of PAGE_TAGS)
        pages[pageIdOf(tag)] = {
            label: t(TAGS[tag]),
            icon: 'settings',
            body: () => {
                const { session } = useTab();
                return toElement(
                    viewOf(SettingsPage, {
                        tag,
                        chat: viewOf(ChatTarget, { home: pageWindow.home }),
                        presets: viewOf(PagePresets, { place: placeOfPage(tag), recent: recentPresets }),
                        get sought() {
                            const sought = soughtSetting();
                            return sought?.session === session() ? sought : null;
                        },
                    }),
                );
            },
        };
    mount(ccContext, () => <CcContext />);
    mount(ccSamplers, () => <CcSamplers />);
    mount(ccUtility, () => <CcUtility />);
    mount(ccOptions, () => <CcOptions support={support} />);
    mount(commonLengths, () => <CommonLengths />);
    mount(tgTop, () => <TgTop />);
    mount(tgSamplers, () => <TgSamplers />);
    mount(tgCfg, () => <TgCfg />);

    const [openedList, setOpenedList] = createSignal<OpenedList | null>(null);
    // Shows a first message or greeting in the messages tab used last. Resolves to an error message, or null.
    const showOpening: (to: Parameters<OldPage['go']>[1]) => Promise<string | null> = async ({ nodeId, card }) => {
        const tab = untrack(tabs.chatTab);
        if (!tab?.title) return t('Go to a tab where this character is first.');
        const to = nodeId !== null ? { message: nodeId } : { greeting: { speaker: card!.character, id: card!.id } };
        const done = await client.send('messages.show', { history: tab.title.history, to });
        if (!done.ok) return done.error;
        const activated = await pageWindow.home.send('tabs.activate', { id: tab.id });
        if (!activated.ok) return activated.error;
        shown();
        return null;
    };
    const swipesPorts = {
        // Asked too while the settings aren't known yet.
        confirmRemove: () => untrack(settings)?.values['confirm_message_delete'] !== false,
        async copy(copied: string) {
            await copyText(copied);
            notices.show({ tone: 'ok', text: text`Copied!` });
        },
    };
    const swipesHost = document.createElement('div');
    document.body.append(swipesHost);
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
                        const found = await options.chats.query('bin.list', page);
                        if (!found.ok) throw new Error(found.error);
                        return found.value as BinItem[];
                    },
                    restored: () => options.characterDeletion.back(),
                }),
            ),
    };

    const worldbuilding = worldbuildingCompat(client, tabs.openPage, {
        text: entryTexts(textsInWindow),
        failed: notices.failed,
    });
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

    pages[PERSONAS_PAGE.id] = {
        label: t('Personas'),
        icon: 'personas',
        body: () => {
            const tab = useTab();
            return toElement(
                viewOf(Personas, {
                    old: { post: options.chats.post, ...options.personas },
                    characters: {
                        rename: options.characterEditor.actions.rename,
                        duplicate: options.characterEditor.actions.duplicate,
                        changePicture: options.characterEditor.actions.uploadAvatar,
                        cropPicture: options.characterEditor.actions.cropAvatar,
                        linkLorebook: options.characterEditor.actions.linkWorld,
                        async remove(chosen) {
                            const why = await deleteCharacters(chosen);
                            if (why !== null) throw text`Not deleted: ${why as Data}`;
                        },
                        listed: listCharacter,
                        edit: (character) => void openCharacterEditor(character),
                    },
                    sortOrder: viewOf(NamedSetting, { setting: 'persona/sort_order' }),
                    levels: [viewOf(ChatTarget, { home: pageWindow.home }), viewOf(PageLevels, {})],
                    thumbnailSize: viewOf(NamedSetting, { setting: 'theme/thumbnail_size' }),
                    worlds: () => worldbuilding.worlds()?.map((world) => world.name as Data) ?? [],
                    openWorld: (world) => void worldbuilding.openWorld(world),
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

    pages[NAME_STYLES_PAGE.id] = {
        label: t('Look'),
        icon: 'styles',
        body: () =>
            toElement(
                viewOf(NameStyleScreen, {
                    openEntry: (world, entry) => void worldbuilding.openEntryAt(world, entry),
                }),
            ),
    };

    pages[CHARACTERS_PAGE.id] = {
        label: t('Characters'),
        icon: 'characters',
        body: () => <Characters old={options.characters} />,
    };

    const CharacterEditorTags = (props: { character: string }) => {
        const list = createAssigned();
        const ports = options.characterEditor.tags(props.character, (view) => list.show(view));
        onCleanup(() => ports.stop());
        return viewOf(AssignTags, { list, input: ports.input, tags: ports.tags });
    };
    const NewCharacterTags = (props: {
        ids: readonly string[];
        set: (ids: string[]) => void;
        uses: Readonly<Record<string, boolean>>;
        setUses: (uses: Record<string, boolean>) => void;
    }) => {
        const list = createAssigned();
        const ports = options.characterEditor.newTags(
            () => [...props.ids],
            (ids) => props.set(ids),
            (view) => list.show(view),
            () => ({ ...props.uses }),
            (uses) => props.setUses(uses),
        );
        createEffect(
            // Reads every id and switch: the view updates them in place.
            () => JSON.stringify([props.ids, props.uses]),
            () => ports.refresh(),
        );
        onCleanup(() => ports.stop());
        return viewOf(AssignTags, { list, input: ports.input, tags: ports.tags });
    };
    pages[CHARACTER_EDITOR_PAGE.id] = {
        label: t('Character'),
        icon: 'character',
        bySubject: true,
        body: () => {
            const tab = useTab();
            const old: CharacterEditorOldPage = {
                ...options.characterEditor,
                fieldTab: () => options.characterEditor.fieldTab(tab.session()),
                animated: backgrounds.animatedThumbnails,
                openUsageStats: async (character) => {
                    const opened = await tab.openPage(USAGE_STATS_PAGE.id);
                    if ('error' in opened) return opened.error;
                    const shown = await opened.client.send('usageStats.open', { of: 'character', character });
                    return shown.ok ? null : shown.error;
                },
                openHistory: (character) => characters.run('character.history', character, { from: tab.id }),
            };
            return toElement(
                viewOf(CharacterEditor, { old, tags: { of: CharacterEditorTags, new: NewCharacterTags } }),
            );
        },
    };

    pages[TAGS_PAGE.id] = {
        label: t('Tags'),
        icon: 'tags',
        body: () => {
            const manager = createManager();
            const attached = options.tagManager.attach(manager.show);
            onCleanup(() => attached.stop());
            return toElement(viewOf(TagManager, { manager, old: attached.ports }));
        },
    };

    pages[HELP_PAGE.id] = {
        label: t('Help'),
        icon: 'help',
        body: () => toElement(viewOf(Help, {})),
    };

    const opening = chatOpening({
        home: pageWindow.home,
        client,
        old: options.chats,
        open: tabs.open,
        shown,
        failed: notices.failed,
    });
    const deleteCharacters = characterDeletion({
        client,
        old: options.characterDeletion,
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
        const { id } = useTab();
        const ports = chatPorts({
            old: options.chats,
            animated: backgrounds.animatedThumbnails,
            openEntryAt: (book, entry) => void worldbuilding.openEntryAt(book, entry),
            lorebooks: () => worldbuilding.worlds()?.map((world) => ({ id: world.id, name: world.name as Data })) ?? [],
            editCharacter: (character) => openCharacterEditor(character, { permanent: true }),
            swipes: { old: swipesPorts, seen: seenSwipes },
            unconfirmed,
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

    // Where nobody is in use to import with, the page asks whom.
    commands.register([
        {
            id: 'messages.import',
            label: t('Import messages…'),
            category: t('Messages'),
            icon: iconClass('page'),
            when: () => characterInUse(drawnChats.active()) === null,
            run: () => openRecentHistory(tabs.openPage),
        },
    ]);

    const { main, tabStrip, home, pageTabs } = options.containers;
    const tabsView = tabsModel({ client: pageWindow.home, old: { shown, failed: notices.failed }, pages, t });
    commands.register(tabsView.commands());
    commands.register(tabsView.pageCommands());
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
            />
        ),
        windowTab,
    );
    // `pageWindow` that also notifies the old page of each released session.
    const releasing: typeof pageWindow = {
        ...pageWindow,
        release(session) {
            pageWindow.release(session);
            options.tabs.released(session);
        },
    };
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
                    window={releasing}
                    openPage={openPage}
                    launcher={(from) => toElement(launcher(from))}
                    chat={() => <InTab page={() => <ChatTab />} />}
                    drawn={appearance.dress}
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
    // `Layout` draws the tabs' bodies in the tab groups instead.
    home.hidden = true;
    pageTabs.hidden = true;

    const hasWindow = session.listen({
        fresh: () => void pageWindow.reconnected(),
        receive: (message) => {
            if (message.type === 'views') pageWindow.receive(message as ViewPush);
        },
    });
    if (hasWindow) void pageWindow.reconnected();

    return {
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
                options.tabs.shown();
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
            keepBindingsIn: (storage: BindingStorage) => {
                commands.keepBindingsIn(storage);
            },
            openMenu: (anchor: Anchor, list: readonly Command[]) => {
                surfaces.openMenu(anchor, list);
            },
            openPalette: () => {
                surfaces.palette.set(true);
            },
            keySettings: surfaces.keySettings,
            overrides: commands.overrides,
            attachActions: focusActions.attach,
        },
        backgrounds,
        characterEditor: {
            // `openCharacterEditor`, permanent if `heldOpen(event)`. Resolves to an error message, or null.
            open: (character: string, event?: Event, greeting?: { id: number; hash: number }) =>
                openCharacterEditor(character, { permanent: heldOpen(event), ...(greeting ? { greeting } : {}) }),
            // `newCharacter`, permanent if `heldOpen(event)`. Resolves to an error message, or null.
            create: (event?: Event) => newCharacter({ permanent: heldOpen(event) }),
        },
        characterActions: characters.run,
        listCharacter,
        personas: personasCompat(client, options.chats.post),
        presets,
        characterLists: {
            // Mounts in page-tab `session`, or the old page's session if omitted. Call the result's `dispose` to unmount.
            mount(
                hosts: CharacterListHosts,
                where: { session?: string; idPrefix?: string; region?: HTMLElement } = {},
            ) {
                const { session, ...drawn } = where;
                return mountCharacterList(hosts, session === undefined ? oldTab : sessionTab(session), drawn);
            },
        },
        textBox(host: HTMLElement, initial: string, placeholder: string, old: TextBoxPorts) {
            const state = createTextBox(initial);
            const dispose = mount(host, () => <TextBox state={state} placeholder={placeholder} old={old} />);
            return { show: state.show, text: state.read, state, dispose };
        },
        expandedText(
            initial: string,
            old: Parameters<typeof ExpandedText>[0]['old'],
            settings: {
                modal: boolean;
                preview?: (text: string) => Promise<string>;
                state?: ReturnType<typeof createTextBox>;
                closed(): void;
            },
        ) {
            const host = document.createElement('div');
            if (!settings.modal) host.className = 'editorLayer';
            document.body.append(host);
            const state = settings.state ?? createTextBox(initial);
            let finished = false;
            let resolve: () => void = () => {};
            const closed = new Promise<void>((done) => {
                resolve = done;
            });
            const close = () => {
                if (finished) return;
                finished = true;
                dispose();
                host.remove();
                settings.closed();
                resolve();
            };
            const body = () => <ExpandedText state={state} old={old} close={close} preview={settings.preview} />;
            const dispose = mount(host, () =>
                settings.modal ? (
                    <DialogSurface title={t('Expand the editor')} wide large okLabel={t('Restore')} onAnswer={close}>
                        {body()}
                    </DialogSurface>
                ) : (
                    <EditorLayer
                        host={host}
                        title={t('Restore')}
                        close={close}
                        attach={(host) => (document.getElementById('movingDivs') ?? document.body).append(host)}
                    >
                        {body()}
                    </EditorLayer>
                ),
            );
            return { close, closed };
        },
        tagManager: {
            open: () => tabs.openPage(TAGS_PAGE.id),
            maintenance: (view: MaintenanceView) => askKit<boolean>((answer) => viewOf(Maintenance, { view, answer })),
            delete: (tag: TagName, old: DeletePorts) =>
                askKit<DeleteAnswer | null>((answer) => viewOf(DeleteTag, { tag, old, answer })),
        },
        swipes: swipesCompat(setOpenedList),
        worldbuilding,
        /** For old code's texts, which no page tab draws. */
        texts: {
            box: textsInWindow.box,
            filled: textsInWindow.filled,
            pill: texts.pill,
            macros: texts.macros,
        },
        help: {
            // Shows help topic `name` in the help tab. Resolves to an error message, or null.
            open: (name: string) => showInPage(HELP_PAGE.id, 'help.open', { name }),
        },
        // Resolves to why nothing was deleted; null if they were, or if the user gave it up.
        deleteCharacters,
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
            ...nameStylesCompat(tabs.openPage),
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
            ...settingsCompat(client),
            setSupport,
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
