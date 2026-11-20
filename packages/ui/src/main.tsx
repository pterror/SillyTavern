import {
    TagManager,
    createManager,
    DeleteTag,
    Maintenance,
    TagInput,
    AssignedTags,
    createAssigned,
} from '@st/tags/page';
import type {
    ManagerPorts,
    MergeTag,
    DeletePorts,
    MaintenanceView,
    InputConfig,
    InputPorts,
    AssignedPorts,
} from '@st/tags/page';
import { For, createSignal } from 'solid-js';
import { ask } from '@st/page/dialog';
import {
    cropGroupAvatar,
    GroupEditor,
    MissingMembers,
    createGroupEditor,
    GroupRows,
    BulkControls,
    BulkTags,
    createBulkTags,
    createCharacterActions,
    actionMenu,
    GroupFilters,
    createGroupFilters,
    BrowserRows,
    BrowserPagination,
    createBrowser,
    Search,
    SortPicker,
    SavedViews,
    TagFilters,
    FolderBreadcrumbs,
    createControls,
} from '@st/character-browser/page';
import type {
    OldPage as CharacterBrowserOldPage,
    ControlPorts,
    GroupPorts,
    GroupEditorPorts,
    CropWidget,
    ActionPorts,
    BulkTagPorts,
    BulkTagView,
} from '@st/character-browser/page';
import { Presets, presetsCompat } from '@st/presets/page';
import type { OldPage as PresetsOldPage, Family as PresetFamily } from '@st/presets/page';
import type { ChatOwner, ViewPush } from '@st/protocol';

export type { ViewFrame } from '@st/protocol';
export { SERVER_OWNED } from '@st/settings/page';
export { TRIGGER_MARK_CLASS, TRIGGER_MARK_EARLIER_CLASS } from '@st/protocol/looks';
export * from '@st/occlusion';
import { createClient } from '@st/page/client';
import { createCommands } from '@st/page/commands';
import type { BindingStorage, Command } from '@st/page/commands';
import { commandSurfaces } from '@st/page/command-surfaces';
import { createFocusActions } from '@st/page/focus-actions';
import type { Anchor } from '@st/page/command-surfaces';
import { documentLookSheet } from '@st/page/looks';
import { hostPopoversInModals } from '@st/page/popover';
import { inlineName, nameElement } from '@st/page/name';
import { DRAWN_VIEW } from '@st/protocol/looks';
import type { Declaration, LookState } from '@st/protocol/looks';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { AnimationOption, BackgroundLayer, Backgrounds, backgroundsCompat } from '@st/backgrounds/page';
import type { BackgroundsTab } from '@st/backgrounds/page';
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
} from '@st/settings/page';
import type { Support } from '@st/settings/page';
import { Alternatives, alternativesCompat } from '@st/alternatives/page';
import type { Look, OldPage } from '@st/alternatives/page';
import { Activations, activationsCompat } from '@st/activations/page';
import type { Look as ActivationsLook, OldPage as ActivationsOldPage } from '@st/activations/page';
import { UsageStats } from '@st/usage-stats/page';
import type { Buttons as UsageStatsButtons, OldPage as UsageStatsOldPage } from '@st/usage-stats/page';
import { Help, helpCompat } from '@st/help/page';
import { RecentHistory, recentHistoryCompat } from '@st/recent-history/page';
import type { OldPage as RecentHistoryOldPage } from '@st/recent-history/page';
import { LookScreen, looksCompat } from '@st/looks/page';
import { Worldbuilding, worldbuildingCompat } from '@st/worldbuilding/page';
import type { OldPage as HelpOldPage } from '@st/help/page';
import type { OldPage as WorldbuildingOldPage } from '@st/worldbuilding/page';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';

export type StartOptions = {
    groupLists: {
        editor: {
            host: HTMLElement;
            missing: HTMLElement;
            old: GroupEditorPorts;
            input: InputPorts;
            tags: AssignedPorts;
            crop: CropWidget;
        };
        candidates: { rows: HTMLElement; pagination: HTMLElement; filters: HTMLElement; old: GroupPorts };
        members: { rows: HTMLElement; pagination: HTMLElement; filters: HTMLElement; old: GroupPorts };
    };
    characterBrowser: {
        bulk: HTMLElement;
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
    presets: { hosts: { family: string; id: string; element: HTMLElement }[]; old: PresetsOldPage };
    headers: () => Record<string, string>;
    t: (text: string, key?: string) => string;
    quietPrompt: (prompt: string) => Promise<string>;
    currentChat: () => ChatOwner | null;
    /** Whether holding Ctrl (Cmd on a Mac) shows the cheatsheet */
    holdShowsKeys: () => boolean;
    alternatives: OldPage;
    activations: ActivationsOldPage;
    usageStats: UsageStatsOldPage;
    help: HelpOldPage;
    recentHistory: RecentHistoryOldPage;
    worldbuilding: WorldbuildingOldPage;
    containers: {
        backgrounds: HTMLElement;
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
        worldbuilding: HTMLElement;
        usageStats: UsageStatsButtons;
    };
};

export function start(options: StartOptions) {
    hostPopoversInModals(document);
    const looks = documentLookSheet(document);
    const client = createClient({ headers: options.headers, looks });
    // Brings the trigger mark's rules, which every chat draws.
    client.view(DRAWN_VIEW);
    const commands = createCommands();
    const focusActions = createFocusActions(commands, options.t);
    const surfaces = commandSurfaces({ commands, focusActions, holdShowsKeys: options.holdShowsKeys, t: options.t });
    const ui: Ui = { client, commands, focusActions, t: options.t };
    const mount = (container: HTMLElement, surface: () => JSX.Element) =>
        render(() => <UiProvider value={ui}>{surface()}</UiProvider>, container);

    const presets = presetsCompat(client, options.presets.old);
    const characterBrowser = createBrowser();
    const characterControls = createControls();
    const controls = options.characterBrowser.controls;
    mount(options.characterBrowser.search, () => <Search controls={characterControls} old={controls} />);
    mount(options.characterBrowser.sort, () => <SortPicker controls={characterControls} old={controls} />);
    mount(options.characterBrowser.saved, () => <SavedViews controls={characterControls} old={controls} />);
    mount(options.characterBrowser.tagFilters, () => <TagFilters controls={characterControls} old={controls} />);
    mount(options.characterBrowser.folderBreadcrumbs, () => (
        <FolderBreadcrumbs controls={characterControls} old={controls} />
    ));
    const characterActions = createCharacterActions();
    const bulkCommands = actionMenu(characterActions, options.characterBrowser.actions, options.t);
    commands.register(bulkCommands);
    const rowActions = {
        state: characterActions,
        old: options.characterBrowser.actions,
        menu: (anchor: Anchor) => {
            surfaces.openMenu(anchor, bulkCommands);
        },
    };
    mount(options.characterBrowser.rows, () => (
        <BrowserRows browser={characterBrowser} actions={rowActions} host={options.characterBrowser.rows} />
    ));
    mount(options.characterBrowser.bulk, () => <BulkControls {...rowActions} />);
    mount(options.characterBrowser.pagination, () => (
        <BrowserPagination browser={characterBrowser} old={options.characterBrowser.old} />
    ));
    const groupEditor = createGroupEditor();
    const groupTags = createAssigned();
    mount(options.groupLists.editor.host, () => (
        <GroupEditor
            state={groupEditor}
            old={options.groupLists.editor.old}
            worlds={() => worldbuilding.worlds()?.map((world) => world.name) ?? []}
            tags={() => (
                <div id="group_tags_div" class="wide100p">
                    <TagInput
                        config={{
                            id: 'groupTagInput',
                            className: 'text_pole textarea_compact tag_input flex1 margin0',
                            placeholder: 'Search / Create tags',
                            maxLength: undefined,
                        }}
                        old={options.groupLists.editor.input}
                    />
                    <div id="groupTagList" class="tags tags_reserve_row paddingTopBot5" data-solid-tags="">
                        <AssignedTags list={groupTags} old={options.groupLists.editor.tags} />
                    </div>
                </div>
            )}
        />
    ));
    mount(options.groupLists.editor.missing, () => (
        <MissingMembers state={groupEditor} old={options.groupLists.editor.old} />
    ));
    const groupCandidates = createBrowser();
    const groupMembers = createBrowser();
    const groupCandidateFilters = createGroupFilters();
    const groupMemberFilters = createGroupFilters();
    const groupSizes = [5, 10, 25, 50, 100, 200, 500, 1000];
    for (const [kind, browser] of [
        ['candidates', groupCandidates],
        ['members', groupMembers],
    ] as const) {
        const config = options.groupLists[kind];
        mount(config.filters, () => (
            <GroupFilters
                kind={kind}
                controls={kind === 'members' ? groupMemberFilters : groupCandidateFilters}
                old={config.old}
            />
        ));
        mount(config.rows, () => <GroupRows browser={browser} old={config.old} />);
        mount(config.pagination, () => (
            <BrowserPagination
                browser={browser}
                old={config.old}
                id={`group-${kind}-page-size`}
                label={kind === 'members' ? 'Members per page' : 'Candidates per page'}
                sizes={groupSizes}
            />
        ));
    }
    for (const host of options.presets.hosts)
        mount(host.element, () => <Presets family={host.family as PresetFamily} id={host.id} old={presets} />);

    const [tab, setTab] = createSignal<BackgroundsTab>('system');
    const backgroundsOptions = { quietPrompt: options.quietPrompt };
    const { backgrounds, backgroundLayer, backgroundAnimation } = options.containers;
    mount(backgrounds, () => (
        <Backgrounds options={backgroundsOptions} container={backgrounds} tab={tab()} onTab={(next) => setTab(next)} />
    ));
    mount(backgroundLayer, () => <BackgroundLayer element={backgroundLayer} />);
    mount(backgroundAnimation, () => <AnimationOption />);

    const { settingsLevels, ccContext, ccSamplers, ccUtility, ccOptions, tgTop, tgSamplers, tgCfg, commonLengths } =
        options.containers;
    const [support, setSupport] = createSignal<Support>({
        functionCalling: false,
        image: false,
        video: false,
        audio: false,
    });
    mount(settingsLevels, () => <LevelSlider />);
    mount(ccContext, () => <CcContext />);
    mount(ccSamplers, () => <CcSamplers />);
    mount(ccUtility, () => <CcUtility />);
    mount(ccOptions, () => <CcOptions support={support} />);
    mount(commonLengths, () => <CommonLengths />);
    mount(tgTop, () => <TgTop />);
    mount(tgSamplers, () => <TgSamplers />);
    mount(tgCfg, () => <TgCfg />);

    const [look, setLook] = createSignal<Look | null>(null);
    const alternativesHost = document.createElement('div');
    document.body.append(alternativesHost);
    mount(alternativesHost, () => (
        <Alternatives look={look()} old={options.alternatives} onClose={() => setLook(null)} />
    ));

    const [activationsLook, setActivationsLook] = createSignal<ActivationsLook | null>(null);
    const activations = activationsCompat(client, setActivationsLook);
    const activationsHost = document.createElement('div');
    document.body.append(activationsHost);
    mount(activationsHost, () => (
        <Activations look={activationsLook()} old={options.activations} onClose={() => activations.close()} />
    ));

    const usageStatsHost = document.createElement('div');
    document.body.append(usageStatsHost);
    mount(usageStatsHost, () => <UsageStats buttons={options.containers.usageStats} old={options.usageStats} />);

    const worldbuilding = worldbuildingCompat(client, options.worldbuilding);
    mount(options.containers.worldbuilding, () => (
        <Worldbuilding
            shown={worldbuilding.shown()}
            started={worldbuilding.started()}
            target={worldbuilding.target()}
            onTargetOpened={worldbuilding.targetOpened}
            notify={(words, action) => options.worldbuilding.notify(words, action)}
            activationSettings={() => <WorldInfoSettings />}
        />
    ));

    const chatCardHost = document.createElement('div');
    document.body.append(chatCardHost);
    mount(chatCardHost, () => <worldbuilding.ChatCard />);

    const lookHost = document.createElement('div');
    document.body.append(lookHost);
    mount(lookHost, () => <LookScreen />);

    const help = helpCompat(client);
    const helpHost = document.createElement('div');
    document.body.append(helpHost);
    mount(helpHost, () => (
        <Help
            shown={help.shown()}
            old={options.help}
            onRaise={(raise) => help.onRaise(raise)}
            onClose={() => help.close()}
        />
    ));

    const recentHistory = recentHistoryCompat(client);
    const showRecentHistory = (of: 'chat' | 'all') => {
        void recentHistory.open(of).then((refused) => {
            if (refused !== null) options.recentHistory.failed(refused);
        });
    };
    const openRecentHistory = () => {
        showRecentHistory(options.currentChat() ? 'chat' : 'all');
    };
    commands.register([
        {
            id: 'history.recent',
            label: options.t('Recent history'),
            category: options.t('Chat'),
            run: openRecentHistory,
        },
    ]);
    const recentHistoryHost = document.createElement('div');
    document.body.append(recentHistoryHost);
    mount(recentHistoryHost, () => (
        <RecentHistory
            shown={recentHistory.shown()}
            old={options.recentHistory}
            onShow={showRecentHistory}
            onClose={() => recentHistory.close()}
        />
    ));

    return {
        receive: (push: ViewPush) => {
            client.receive(push);
        },
        reconnected: () => client.reconnected(options.currentChat()),
        closeChat: () => client.send('chat.close', {}),
        commands: {
            register: commands.register,
            all: commands.all,
            shownKeys: commands.shownKeys,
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
            holdChanged: surfaces.holdChanged,
            keySettings: surfaces.keySettings,
            overrides: commands.overrides,
            attachActions: focusActions.attach,
        },
        backgrounds: backgroundsCompat(client, tab, options.quietPrompt, options.t),
        presets,
        characterBrowser: {
            ...characterBrowser,
            controls: characterControls,
            actions: characterActions,
            async confirmDelete(count: number, samples: BulkTagView['samples']) {
                const answer = await ask(
                    {
                        kind: 'confirm',
                        message: `${options.t('Delete selected characters?')} (${count})`,
                        detail: options.t('This permanently deletes the selected characters.'),
                        body: () => (
                            <div id="bulk_delete_avatars_block" class="avatars_inline avatars_inline_small">
                                <For each={samples}>
                                    {(sample) => (
                                        <div class="avatar">
                                            <img src={sample.image} alt={sample.name} title={sample.name} />
                                        </div>
                                    )}
                                </For>
                            </div>
                        ),
                        checkbox: { label: options.t('Also delete the chat files'), checked: false },
                    },
                    options.t,
                );
                return answer === null ? null : answer.checked;
            },
            bulkTags(view: BulkTagView, old: BulkTagPorts) {
                const host = document.createElement('div');
                document.body.append(host);
                const state = createBulkTags();
                state.show(view);
                const dispose = mount(host, () => (
                    <BulkTags
                        state={state}
                        old={old}
                        input={() => (
                            <TagInput
                                config={{
                                    id: 'bulkTagInput',
                                    className: 'text_pole tag_input wide100p margin0',
                                    placeholder: 'Search / Create tags',
                                    maxLength: 25,
                                }}
                                old={old.input}
                            />
                        )}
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
        },
        groupLists: {
            editor: groupEditor,
            tags: groupTags,
            crop: (source: string) => cropGroupAvatar(source, options.groupLists.editor.crop, options.t),
            async confirm(action: 'delete' | 'restore') {
                return (
                    (await ask(
                        {
                            kind: 'confirm',
                            message: options.t(action === 'delete' ? 'Delete the group?' : 'Restore the group avatar?'),
                            detail: options.t(
                                action === 'delete'
                                    ? 'This also deletes all chats with this group.'
                                    : 'Your custom image will be replaced with a collage.',
                            ),
                        },
                        options.t,
                    )) !== null
                );
            },
            candidates: { ...groupCandidates, controls: groupCandidateFilters },
            members: { ...groupMembers, controls: groupMemberFilters },
            popout(host: HTMLElement) {
                return mount(host, () => (
                    <>
                        <div class="group_pagination">
                            <BrowserPagination
                                browser={groupMembers}
                                old={options.groupLists.members.old}
                                id="group-popout-page-size"
                                label="Members per page"
                                sizes={groupSizes}
                            />
                        </div>
                        <div
                            class="rm_group_members overflowYAuto flex-container"
                            data-empty-text={options.t('Group is empty.')}
                        >
                            <GroupRows browser={groupMembers} old={options.groupLists.members.old} />
                            <MissingMembers state={groupEditor} old={options.groupLists.editor.old} popout />
                        </div>
                    </>
                ));
            },
        },
        tagManager: {
            assigned(host: HTMLElement, old: AssignedPorts) {
                const list = createAssigned();
                const dispose = mount(host, () => <AssignedTags list={list} old={old} />);
                return { show: list.show, dispose };
            },
            input(host: HTMLElement, config: InputConfig, old: InputPorts) {
                return mount(host, () => <TagInput config={config} old={old} />);
            },
            maintenance(host: HTMLElement, view: MaintenanceView) {
                return mount(host, () => <Maintenance view={view} />);
            },
            delete(host: HTMLElement, tag: MergeTag, old: DeletePorts) {
                return mount(host, () => <DeleteTag tag={tag} old={old} />);
            },
            mount(host: HTMLElement, old: ManagerPorts) {
                const manager = createManager();
                const dispose = mount(host, () => <TagManager manager={manager} old={old} />);
                return { show: manager.show, dispose };
            },
        },
        alternatives: alternativesCompat(setLook),
        activations,
        worldbuilding,
        help: {
            open: (name: string) => help.open(name),
        },
        recentHistory: { open: openRecentHistory },
        names: {
            element: nameElement,
            inline: inlineName,
            hold: looks.hold,
            add: looks.add,
            drop: looks.drop,
        },
        looks: {
            ...looksCompat(client),
            setDeclarations: async (
                level: { theme: true } | { thing: string },
                state: LookState,
                set: Declaration[],
                reset: string[],
            ): Promise<string | null> => {
                const answer = await client.send('looks.setDeclarations', { level, state, set, reset });
                return answer.ok ? null : answer.error;
            },
        },
        settings: {
            ...settingsCompat(client),
            setSupport,
        },
    };
}

export type NewUi = ReturnType<typeof start>;
