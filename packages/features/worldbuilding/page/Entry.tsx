import { elementSetup } from '@st/page/element';
import { For, Match, Show, Switch, createEffect, createSignal, onSettled } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import type { Tab } from '@st/page/context';
import { ask } from '@st/page/dialog';
import { Name } from '@st/page/name';
import { PAGE as NAME_STYLES_PAGE } from '@st/name-styles/protocol';
import { LOOP_CHECK_VISITS_PER_WRITE, MAX_CARDS_PER_REQUEST, MENTION_PAGES_AT_MOST } from '../protocol.ts';
import type {
    DamagedEntryView,
    MentionsPage,
    OpenEntryView,
    EntrySettings,
    BacklinksSection,
    BacklinksView,
    RelationKind,
} from '../protocol.ts';
import { Cell, DamagedCard, Label, Picture } from './Cards.tsx';
import { REGION_ATTRIBUTES } from './Drag.tsx';
import type { CardActions } from './Cards.tsx';
import { useWb } from './context.ts';
import type { Wb } from './context.ts';
import { dismissOn } from './dismiss.ts';
import { localDrafts } from './local-drafts.ts';
import { Editable } from './Editable.tsx';
import { hoverCards } from './HoverCard.tsx';
import { Icon } from './icons.tsx';
import { Names, Triggers } from './Keys.tsx';
import { EntrySettingsPopover } from './EntrySettings.tsx';
import { StatusDot, statusOf } from './Status.tsx';
import { RelationsLine } from './Relations.tsx';
import { chooseFile } from './Switcher.tsx';
import { SelectionMenu } from './Selection.tsx';
import type { Selected } from './Selection.tsx';
import { EntryText } from './Text.tsx';
import { EntryContent } from './EntryContent.tsx';
import { WorldChoice } from './WorldChoice.tsx';
import { offerUndo, putInWorld } from './between-worlds.ts';
import { fill } from './format.ts';
import { PHONE } from './layout.ts';

// Rightward swipe distance (px), more horizontal than vertical, that goes back to the world.
const SWIPE_BACK = 80;
const isPhone = () => window.matchMedia(PHONE).matches;

// Opens the name styles page from this tab at `thing`; refusals are shown on the page.
async function showLook(tab: Tab, wb: Wb, thing: string): Promise<void> {
    const opened = await tab.openPage(NAME_STYLES_PAGE.id);
    if ('error' in opened) {
        wb.failed(opened.error);
        return;
    }
    const shown = await opened.client.send('nameStyles.open', { thing });
    if (!shown.ok) wb.failed(shown.error);
}

export function DamagedEntryPage(props: { entry: DamagedEntryView; worldName: string; onWorld: () => void }) {
    return (
        <article class="wb-entry">
            <div class="wb-rels">
                <button type="button" class="wb-rels-world" onClick={() => props.onWorld()}>
                    {props.worldName}
                </button>
            </div>
            <DamagedCard label={props.entry.label} />
        </article>
    );
}

export function EntryPage(props: {
    entry: OpenEntryView;
    backlinks: Extract<BacklinksView, { book: string }> | null;
    kinds: RelationKind[];
    worldName: string;
    groupBy: string | null;
    actions: CardActions;
    onWorld: () => void;
}) {
    const { t } = useUi();
    const wb = useWb();
    const tab = useTab();
    const hover = hoverCards();
    const [placing, setPlacing] = createSignal(false);
    const [menu, setMenu] = createSignal(false);
    const [selected, setSelected] = createSignal<Selected | null>(null);
    let settingsButton: HTMLButtonElement | undefined;
    let menuOpener: HTMLButtonElement | undefined;
    const toggleMenu = (button: HTMLButtonElement) => {
        menuOpener = button;
        setPlacing(false);
        setMenu(!menu());
    };
    let swipedFrom: { x: number; y: number } | null = null;
    const at = () => ({ book: props.entry.book, entry: props.entry.entry });
    const edited = () => ({ ...at(), version: props.entry.version });
    carryLocalDrafts(() => props.entry);
    const newEntryKind = () => {
        const kinds = props.kinds.filter((kind) => kind.mergingInto === null);
        return kinds.find((kind) => kind.id === props.groupBy) ?? kinds[0] ?? null;
    };
    return (
        <article
            class="wb-entry wb-hover-host"
            onTouchStart={(event) => {
                const touch = event.touches[0];
                const editing = event.target instanceof Element && event.target.closest('.wb-text-editing') !== null;
                swipedFrom = touch && !editing && isPhone() ? { x: touch.clientX, y: touch.clientY } : null;
            }}
            onTouchEnd={(event) => {
                const touch = event.changedTouches[0];
                const from = swipedFrom;
                swipedFrom = null;
                if (!touch || !from) return;
                const across = touch.clientX - from.x;
                if (across > SWIPE_BACK && Math.abs(touch.clientY - from.y) < across / 2) props.onWorld();
            }}
        >
            <div class="wb-phone-bar">
                <button
                    type="button"
                    class="right_menu_button interactable wb-icon-button wb-phone-back"
                    aria-label={t('Back to world')}
                    onClick={() => props.onWorld()}
                >
                    <Icon name="back" />
                </button>
                <span class="wb-phone-rels">
                    {props.entry.relations
                        .filter((relation) => !relation.targetDeleted)
                        .map((relation) => `${relation.kindName ?? ''}: ${relation.target?.text ?? ''}`)
                        .join(' · ')}
                </span>
                <button
                    type="button"
                    class="right_menu_button interactable wb-icon-button"
                    aria-label={t('More')}
                    aria-expanded={menu() ? 'true' : 'false'}
                    onClick={(event) => toggleMenu(event.currentTarget)}
                >
                    <Icon name="more" />
                </button>
            </div>
            <RelationsLine
                entry={props.entry}
                worldName={props.worldName}
                kinds={props.kinds}
                onWorld={props.onWorld}
            />
            <Show when={props.entry.alsoIn.length > 0}>
                <div class="wb-rels">
                    <span>{fill(t('Also in ${0}.'), props.entry.alsoIn.map(({ name }) => name).join(', '))}</span>
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            checked={wb.onlyHere()}
                            onChange={(event) => wb.setOnlyHere(event.currentTarget.checked)}
                        />
                        {t('Change it only in this world')}
                    </label>
                </div>
            </Show>
            <EntryContent
                entry={props.entry}
                title={
                    <>
                        <Editable
                            class="wb-entry-name"
                            label={t('Title')}
                            value={props.entry.title ?? ''}
                            onSave={(title) =>
                                void wb.edit('worldbuilding.setEntryTitle', { ...edited(), title }, 'title')
                            }
                        >
                            <Switch>
                                <Match when={props.entry.label.labelKind === 'name'}>
                                    <Name named={props.entry.label} />
                                </Match>
                                <Match when={props.entry.label.labelKind === 'title'}>
                                    <span>{props.entry.label.text}</span>
                                </Match>
                                <Match when={props.entry.label.labelKind === 'excerpt'}>
                                    <span class="wb-ghost">{t('Title')}</span>
                                </Match>
                            </Switch>
                        </Editable>
                        <Show when={props.entry.keys.some((key) => key.isName)}>
                            <button
                                type="button"
                                class="right_menu_button interactable wb-icon-button"
                                aria-label={t('Look')}
                                title={t('Look')}
                                onClick={() => void showLook(tab, wb, props.entry.entry)}
                            >
                                <Icon name="pencil" />
                            </button>
                        </Show>
                        <button
                            ref={(element) => (settingsButton = element)}
                            type="button"
                            class="right_menu_button interactable wb-icon-button"
                            aria-label={t('Entry settings')}
                            title={t('Entry settings')}
                            aria-expanded={placing() ? 'true' : 'false'}
                            onClick={() => {
                                setMenu(false);
                                setPlacing(!placing());
                            }}
                        >
                            <StatusDot status={statusOf(props.entry.settings)} />
                            <Show when={props.entry.settingsDifferFromDefaults}>
                                <span class="wb-dot" aria-hidden="true" />
                            </Show>
                        </button>
                        <span class="wb-fill" />
                        <button
                            type="button"
                            class="right_menu_button interactable wb-icon-button wb-entry-more"
                            aria-label={t('More')}
                            aria-expanded={menu() ? 'true' : 'false'}
                            onClick={(event) => toggleMenu(event.currentTarget)}
                        >
                            <Icon name="more" />
                        </button>
                        <Show when={placing()}>
                            <EntrySettingsPopover
                                settings={props.entry.settings}
                                characterFilter={props.entry.characterFilter}
                                tokens={props.entry.tokens}
                                opener={() => settingsButton}
                                onClose={() => setPlacing(false)}
                                onSet={(fields: Partial<Omit<EntrySettings, 'characterFilter'>>) =>
                                    void wb.edit('worldbuilding.setEntrySettings', { ...edited(), fields })
                                }
                                onFilter={(change) =>
                                    void wb.edit('worldbuilding.changeCharacterFilter', { ...edited(), change })
                                }
                            />
                        </Show>
                        <Show when={menu()}>
                            <EntryMenu entry={props.entry} opener={() => menuOpener} onClose={() => setMenu(false)} />
                        </Show>
                    </>
                }
                keys={
                    <>
                        <Names entry={props.entry} />
                        <Triggers entry={props.entry} />
                    </>
                }
                body={
                    <EntryText
                        tokens={props.entry.tokens}
                        tokensKey={props.entry.tokensKey}
                        text={props.entry.text}
                        version={props.entry.version}
                        copyOf={{ ...at(), field: 'text' }}
                        links={props.entry.links}
                        onSave={(text, version) =>
                            wb.edit('worldbuilding.setEntryText', { ...at(), version, text }, 'text')
                        }
                        onHover={(element, linkAt) =>
                            hover.watch(element, (target) => {
                                const link = linkAt(target);
                                return link ? { book: props.entry.book, ...link, from: 'word' } : null;
                            })
                        }
                        onOpen={(entry) => wb.open(entry)}
                        onSelect={setSelected}
                    />
                }
            />
            <Show when={selected()} keyed>
                {(selection) => (
                    <SelectionMenu
                        selected={selection}
                        book={props.entry.book}
                        entry={props.entry.entry}
                        kind={props.groupBy}
                        onClose={() => setSelected(null)}
                    />
                )}
            </Show>
            <For each={props.backlinks?.entry === props.entry.entry ? props.backlinks.sections : []}>
                {(section) => (
                    <Backlinks
                        section={section}
                        entry={props.entry}
                        actions={{
                            ...props.actions,
                            hover: {
                                watch: (element, entry) =>
                                    hover.watch(element, () => {
                                        const at = entry();
                                        return at === null
                                            ? null
                                            : { book: props.entry.book, entry: at, element, from: 'card' };
                                    }),
                                hide: hover.hide,
                            },
                        }}
                    />
                )}
            </For>
            <button
                type="button"
                class="menu_button menu_button_icon margin0 whitespacenowrap wb-new-under"
                onClick={() => {
                    const kind = newEntryKind();
                    void wb.act('worldbuilding.createEntry', {
                        book: props.entry.book,
                        after: null,
                        name: null,
                        relation: kind === null ? null : { kind: kind.id, target: props.entry.entry },
                        open: { backlinks: wb.backlinks() },
                        loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
                    });
                }}
            >
                {t('+ New entry')}
                <Show when={newEntryKind()}>
                    {(kind) => (
                        <span class="wb-new-under-rel">
                            {kind().name} → {props.entry.label.text}
                        </span>
                    )}
                </Show>
            </button>
            <Mentions entry={props.entry} watch={hover.watch} />
            <hover.Card />
        </article>
    );
}

// Resends every tab's local copies of the entry's text and title once when the entry is shown; changes the server
// lacks merge in or raise a conflict dialog.
function carryLocalDrafts(entry: () => OpenEntryView) {
    const wb = useWb();
    createEffect(
        () => `${entry().book}:${entry().entry}`,
        () => {
            const { book, entry: id } = entry();
            void (async () => {
                for (const copy of localDrafts.of(book, id)) {
                    const openEntry = entry();
                    if (openEntry.book !== book || openEntry.entry !== id) return;
                    const now = copy.field === 'text' ? openEntry.text : (openEntry.title ?? '');
                    if (copy.text !== now) {
                        const type =
                            copy.field === 'text' ? 'worldbuilding.setEntryText' : 'worldbuilding.setEntryTitle';
                        await wb.edit(
                            type,
                            { book, entry: id, version: copy.version, [copy.field]: copy.text },
                            copy.field,
                        );
                    }
                    localDrafts.drop(copy);
                }
            })();
        },
    );
}

function Backlinks(props: { section: BacklinksSection; entry: OpenEntryView; actions: CardActions }) {
    const wb = useWb();
    const actions: CardActions = {
        ...props.actions,
        grouping: () => ({
            book: props.entry.book,
            kind: props.section.kind,
            kindName: props.section.kindName ?? '',
        }),
    };
    const here = () => ({ entry: props.entry.entry, label: props.entry.label });
    let end: HTMLDivElement | undefined;
    const visibleEnd = () => props.section.firstRank + props.section.entries.length;
    onSettled(() => {
        const watch = new IntersectionObserver((seen) => {
            if (!seen.some((one) => one.isIntersecting) || visibleEnd() >= props.section.count) return;
            const endRank = Math.min(props.section.count, Math.max(visibleEnd() * 2, visibleEnd() + 8));
            const firstRank = Math.max(0, Math.min(props.section.firstRank, endRank - MAX_CARDS_PER_REQUEST));
            void wb.act('worldbuilding.showBacklinksRange', { kind: props.section.kind, firstRank, endRank });
        });
        if (end) watch.observe(end);
        return () => watch.disconnect();
    });
    return (
        <section
            class="wb-section"
            {...REGION_ATTRIBUTES(props.entry.entry, props.entry.label.text, props.section.kind)}
        >
            <h3>
                {props.section.kindName ?? ''} → {props.entry.label.text}
            </h3>
            <div class="wb-grid">
                <For each={props.section.entries}>
                    {(cell) => (
                        <div class={['wb-top-cell', { 'wb-wide': cell.region.length > 0 }]} data-entry={cell.entry}>
                            <Cell cell={cell} region={here()} actions={actions} />
                        </div>
                    )}
                </For>
            </div>
            <div ref={(element) => (end = element)} aria-hidden="true" />
        </section>
    );
}

function Mentions(props: { entry: OpenEntryView; watch: ReturnType<typeof hoverCards>['watch'] }) {
    const { t } = useUi();
    const wb = useWb();
    let end: HTMLDivElement | undefined;
    const pages = () => props.entry.mentionedIn.pages;
    const rows = () => pages().flatMap((page: MentionsPage) => page.entries);
    onSettled(() => {
        const watch = new IntersectionObserver((seen) => {
            const last = pages().at(-1);
            if (!seen.some((one) => one.isIntersecting) || !last || last.next === null) return;
            if (pages().length >= MENTION_PAGES_AT_MOST) return;
            void wb.act('worldbuilding.showMentions', { from: pages()[0]?.cursor ?? null, pages: pages().length + 1 });
        });
        if (end) watch.observe(end);
        return () => watch.disconnect();
    });
    return (
        <Show when={rows().length > 0}>
            <section class="wb-section">
                <h3>
                    <span class="wb-wide-only">
                        {t('Mentioned in')} → {props.entry.label.text}
                    </span>
                    <span class="wb-phone-only">{t('Mentioned in')}</span>
                </h3>
                <For each={rows()}>
                    {(row) => (
                        <div class="wb-mention">
                            <Picture url={row.picture} class="wb-mention-pic" />
                            <div class="wb-mention-body">
                                <div class="wb-mention-from">
                                    <button type="button" onClick={() => wb.open(row.from.thing)}>
                                        <Label named={row.from} />
                                    </button>
                                </div>
                                <div class="wb-mention-sentence">
                                    {row.sentence.before}
                                    <a
                                        class="wb-link"
                                        href="#"
                                        ref={elementSetup<HTMLAnchorElement>((element) =>
                                            props.watch(element, () => ({
                                                book: props.entry.book,
                                                entry: props.entry.entry,
                                                element,
                                                from: 'word',
                                            })),
                                        )}
                                        onClick={(event) => event.preventDefault()}
                                    >
                                        <Name
                                            named={{
                                                thing: props.entry.entry,
                                                text: row.sentence.mention,
                                                labelKind: 'name',
                                            }}
                                            picture={props.entry.picture}
                                        />
                                    </a>
                                    {row.sentence.after}
                                </div>
                            </div>
                        </div>
                    )}
                </For>
                <div ref={(element) => (end = element)} aria-hidden="true" />
            </section>
        </Show>
    );
}

function EntryMenu(props: { entry: OpenEntryView; opener: () => HTMLElement | undefined; onClose: () => void }) {
    const { t } = useUi();
    const wb = useWb();
    const tab = useTab();
    const [sending, setSending] = createSignal<'move' | 'putIn' | null>(null);
    let box: HTMLDivElement | undefined;
    dismissOn(() => box, props.onClose, props.opener, { align: 'end' });
    const at = () => ({ book: props.entry.book, entry: props.entry.entry });
    const isShared = () => props.entry.alsoIn.length > 0;
    const pictureOf = () => ({ ...at(), scope: wb.onlyHere() ? 'here' : 'everywhere' });
    // Start the action before closing the menu so it reads the menu's props while they still exist.
    const run = (action: () => Promise<unknown>) => {
        const started = action();
        props.onClose();
        void started;
    };
    return (
        <div class="wb-menu list-group wb-entry-menu" role="menu" ref={(element) => (box = element)}>
            <Show
                when={sending()}
                keyed
                fallback={
                    <>
                        <button
                            class="list-group-item"
                            type="button"
                            role="menuitem"
                            onClick={() => run(() => showLook(tab, wb, props.entry.entry))}
                        >
                            {t('Look…')}
                        </button>
                        <hr />
                        <button
                            class="list-group-item"
                            type="button"
                            role="menuitem"
                            onClick={() =>
                                run(() =>
                                    wb.act('worldbuilding.duplicateEntry', {
                                        ...at(),
                                        loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
                                    }),
                                )
                            }
                        >
                            {t('Duplicate')}
                        </button>
                        <button
                            class="list-group-item"
                            type="button"
                            role="menuitem"
                            onClick={() => setSending('putIn')}
                        >
                            {t('Also put in world…')}
                        </button>
                        <button
                            class="list-group-item"
                            type="button"
                            role="menuitem"
                            onClick={() => setSending('move')}
                        >
                            {t('Move to world…')}
                        </button>
                        <button
                            class="list-group-item"
                            type="button"
                            role="menuitem"
                            onClick={() =>
                                run(async () => {
                                    const entry = pictureOf();
                                    const file = await chooseFile('image/*');
                                    if (file) await wb.act('worldbuilding.setPicture', entry, file);
                                })
                            }
                        >
                            {t('Set picture…')}
                        </button>
                        <Show when={props.entry.picture !== null}>
                            <button
                                class="list-group-item"
                                type="button"
                                role="menuitem"
                                onClick={() => run(() => wb.act('worldbuilding.removePicture', pictureOf()))}
                            >
                                {t('Remove picture')}
                            </button>
                        </Show>
                        <Show when={isShared()}>
                            <button
                                type="button"
                                role="menuitem"
                                class="list-group-item"
                                onClick={() =>
                                    run(async () => {
                                        const done = await wb.act('worldbuilding.takeOutEntry', at());
                                        offerUndo(wb, done, t('Took ${0} out of this world'));
                                    })
                                }
                            >
                                {t('Take out of this world')}
                            </button>
                        </Show>
                        <button
                            type="button"
                            role="menuitem"
                            class="list-group-item wb-danger"
                            onClick={() =>
                                run(async () => {
                                    offerUndo(wb, await wb.act('worldbuilding.deleteEntry', at()), t('Deleted ${0}'));
                                })
                            }
                        >
                            {isShared() ? t('Delete in every world') : t('Delete')}
                        </button>
                    </>
                }
            >
                {(how) => <SendTo entry={props.entry} how={how} onDone={props.onClose} />}
            </Show>
        </div>
    );
}

function SendTo(props: { entry: OpenEntryView; how: 'move' | 'putIn'; onDone: () => void }) {
    const { t } = useUi();
    const wb = useWb();
    const at = { book: props.entry.book, entry: props.entry.entry };
    return (
        <WorldChoice
            heading={props.how === 'move' ? t('Move to') : t('Also put in')}
            from={props.entry.book}
            onPick={(book, name) =>
                void (async () => {
                    props.onDone();
                    const isMoved = props.how === 'move';
                    const label = props.entry.label.text;
                    const sure =
                        !isMoved ||
                        (await ask(
                            {
                                kind: 'confirm',
                                message: fill(t('Move ${0} to ${1}?'), label, name),
                                detail: t('Its relations stay in this world.'),
                            },
                            t,
                        ));
                    if (sure) await putInWorld(wb, t, { at, label, to: { book, name }, isMoved });
                })()
            }
        />
    );
}
