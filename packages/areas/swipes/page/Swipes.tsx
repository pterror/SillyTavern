import { elementSetup } from '@st/page/element';
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from 'solid-js';
import type { Accessor } from 'solid-js';
import { snapshot } from 'solid-js';
import { useUi } from '@st/page/context';
import { ask } from '@st/page/dialog';
import { COUNTS_VIEW, LIST_VIEW, MATCHES_VIEW } from '../protocol.ts';
import type { CardView, CountsView, GreetingOp, Item, ListView, MatchesView, Target } from '../protocol.ts';
import { TextSurface, createTextSurface } from './TextSurface.tsx';
import { createSeen } from './seen.ts';
import type { Seen } from './seen.ts';

/** An alternative's text drawn for reading, with the parts a search matched marked: pairs of positions in the text */
export type TextReader = {
    show(text: string, matches: readonly number[] | null): void;
    stop(): void;
};

/** An alternative's text in the editor every text uses, started on the text and heard on each edit */
export type EditorOf = {
    text(): string;
    focus(at?: number): void;
    stop(): void;
};

export type OldPage = {
    /** card: the card whose greetings the list is, which the item's macros are filled in from; none for a chat's list */
    reader(
        host: HTMLElement,
        item: { name: string; role: Item['role']; macros: Item['macros']; authorship: Item['authorship'] },
        mesId: number | null,
        card: string | null,
    ): TextReader;
    editor(
        host: HTMLElement,
        item: { name: string; role: Item['role']; macros: Item['macros']; authorship: Item['authorship'] },
        mesId: number | null,
        card: string | null,
        text: string,
        changed: () => void,
    ): EditorOf;
    date(value: string | number): string;
    tokenizer(): Record<string, unknown> | null;
    cantGo(mesId: number): string | null;
    /** to: the message to show, by its node id, or for a card greeting no stored opening holds by the greeting */
    go(mesId: number, to: { nodeId: string | null; card: { avatar: string; id: number } | null }): Promise<void>;
    remove(mesId: number, index: number): Promise<void>;
    confirmRemove(): boolean;
    copy(text: string): Promise<void>;
    greetingsChanged(card: CardView, outcome: unknown): void;
    reordered(mesId: number, current: number): void;
    editAt(event: MouseEvent, rendered: HTMLElement): number | null;
};

export type OpenedList = { target: Target; mesId: number | null; title: string; at?: number };

const keyOf = (target: Target) => JSON.stringify(target);
const FIRST_ROWS = 40;

export function Swipes(props: { openedList: OpenedList | null; old: OldPage; onClose: () => void }) {
    const { client } = useUi();
    const views = {
        list: client.view<ListView>(LIST_VIEW),
        counts: client.view<CountsView>(COUNTS_VIEW),
        matches: client.view<MatchesView>(MATCHES_VIEW),
    };
    const seen = createSeen();
    return (
        <Show when={props.openedList} keyed>
            {(openedList) => (
                <Dialog openedList={openedList} old={props.old} onClose={props.onClose} views={views} seen={seen} />
            )}
        </Show>
    );
}

type RowState = {
    li: HTMLLIElement;
    item: Item;
    surface: ReturnType<typeof createTextSurface>;
    visible: boolean;
};

const idle: (work: (deadline: { timeRemaining(): number }) => void) => void =
    typeof requestIdleCallback === 'function'
        ? (work) => void requestIdleCallback(work, { timeout: 200 })
        : (work) => {
              requestAnimationFrame(() => {
                  const start = performance.now();
                  work({ timeRemaining: () => Math.max(0, 8 - (performance.now() - start)) });
              });
          };

function Dialog(props: {
    openedList: OpenedList;
    old: OldPage;
    onClose: () => void;
    views: {
        list: Accessor<ListView | undefined>;
        counts: Accessor<CountsView | undefined>;
        matches: Accessor<MatchesView | undefined>;
    };
    seen: ReturnType<typeof createSeen>;
}) {
    const { client, commands, focusActions, t } = useUi();
    let active = true;
    onCleanup(() => {
        active = false;
    });
    const key = keyOf(props.openedList.target);
    const greetingsList = 'greetings' in props.openedList.target;
    const valuesCard = 'greetings' in props.openedList.target ? props.openedList.target.greetings : null;
    const mesId = props.openedList.mesId;

    const isOurs = (list: ListView | undefined) => !!list?.target && keyOf(list.target) === key;
    const [seen, setSeen] = createSignal<Seen | null>(null);
    void props.seen.find(key).then((seenEntry) => {
        if (active) setSeen(seenEntry);
    });
    const list = createMemo(() => {
        const live = props.views.list();
        if (isOurs(live) && (live!.complete || !seen())) return live!;
        return seen()?.list ?? null;
    });
    const items = () => list()?.items ?? [];
    const total = () => list()?.total ?? 0;
    const byIndex = createMemo(() => new Map(items().map((item) => [item.index, item])));
    const itemAt = (index: number) => byIndex().get(index);
    const counts = () => (isOurs(props.views.list()) ? props.views.counts()?.counts : seen()?.counts.counts) ?? {};
    const current = () => list()?.current ?? null;
    const matches = () => props.views.matches()?.matches ?? null;
    const searching = () => {
        const view = props.views.matches();
        return view?.matches != null && view.checked < view.total;
    };
    const matchesKey = createMemo(() => JSON.stringify(matches()));

    const [query, setQuery] = createSignal('');
    const [notice, setNotice] = createSignal<string | null>(null);
    const [editing, setEditing] = createSignal<{ id: string; at?: number } | null>(null);
    const [same, setSame] = createSignal<{ at: string; avatar: string; id: number; position: number } | null>(null);
    const sameAt = (at: string) => {
        const found = same();
        return found?.at === at ? found.position : null;
    };
    const clearSame = (at: string) => {
        if (same()?.at === at) setSame(null);
    };
    const [drop, setDrop] = createSignal<{ id: string; side: 'before' | 'after' } | null>(null);
    const [ticks, setTicks] = createSignal<{ top: number; current: boolean }[]>([]);

    const [opened, setOpened] = createSignal(false);
    const open = () =>
        void client
            .send('swipes.open', { target: props.openedList.target, tokenizer: props.old.tokenizer() })
            .then(() => {
                if (active) setOpened(true);
            });
    open();
    createEffect(
        () => opened() && props.views.list()?.target === null,
        (reopen) => {
            if (reopen) {
                setOpened(false);
                open();
            }
        },
    );
    onCleanup(() => {
        const live = props.views.list();
        if (isOurs(live) && live!.complete) {
            void props.seen.keep({
                key,
                version: client.version(LIST_VIEW),
                list: structuredClone(snapshot(live!)),
                counts: structuredClone(snapshot(props.views.counts() ?? { counts: {} })),
                used: Date.now(),
            });
        }
        void client.send('swipes.close', {});
    });

    let dialog: HTMLDialogElement | undefined;
    let scroller: HTMLOListElement | undefined;
    onSettled(() => dialog?.showModal());

    const rows = new Map<string, RowState>();
    const spansOf = (id: string) => matches()?.[id] ?? null;
    const paint = (row: RowState) => {
        const spans = spansOf(row.item.id);
        const want = `${row.item.text}\u0000${spans?.join(',') ?? ''}`;
        if (row.surface.key() === want) return;
        row.surface.show(row.item.text, spans);
    };
    const isPainted = (row: RowState) =>
        row.surface.key() === `${row.item.text}\u0000${spansOf(row.item.id)?.join(',') ?? ''}`;

    const keepPosition = <T,>(work: () => T) => {
        const anchor = [...rows.values()].find((row) => row.item.index === current() && !hidden(row.item));
        const before = anchor && placed ? anchor.li.getBoundingClientRect().top : null;
        const result = work();
        if (before !== null && anchor && scroller) scroller.scrollTop += anchor.li.getBoundingClientRect().top - before;
        return result;
    };

    const observer = new IntersectionObserver(
        (entries) => {
            keepPosition(() => {
                for (const entry of entries) {
                    const row = rows.get((entry.target as HTMLElement).dataset['id'] ?? '');
                    if (!row) continue;
                    row.visible = entry.isIntersecting;
                    if (row.visible) paint(row);
                }
            });
        },
        { rootMargin: '100% 0px' },
    );
    onCleanup(() => observer.disconnect());

    let idleRunning = false;
    const paintRest = () => {
        if (idleRunning) return;
        idleRunning = true;
        const step = (deadline: { timeRemaining(): number }) => {
            if (!active) return;
            const left = keepPosition(() => {
                for (const row of rows.values()) {
                    if (isPainted(row) || hidden(row.item)) continue;
                    if (deadline.timeRemaining() < 1) {
                        return true;
                    }
                    paint(row);
                }
                return false;
            });
            measure();
            if (left && rows.size > 0) idle(step);
            else idleRunning = false;
        };
        idle(step);
    };
    onCleanup(() => rows.clear());

    const register = (item: Item, surface: ReturnType<typeof createTextSurface>) => {
        let row: RowState | undefined;
        onCleanup(() => {
            if (!row) return;
            observer.unobserve(row.li);
            if (rows.get(item.id) === row) rows.delete(item.id);
        });
        createEffect(
            () => item.text,
            () => {
                if (row && row.surface.key() !== '' && !row.surface.key().startsWith(`${item.text}\u0000`)) {
                    if (row.visible) paint(row);
                    else paintRest();
                }
            },
            { defer: true },
        );
        return (li: HTMLLIElement) => {
            row = { li, item, surface, visible: false };
            rows.set(item.id, row);
            observer.observe(li);
        };
    };

    createEffect(matchesKey, (now, before) => {
        for (const row of rows.values()) if (row.visible) paint(row);
        paintRest();
        measure();
        if (now === 'null' && before !== undefined && before !== 'null') {
            queueMicrotask(() => scrollTo(current() ?? 0, false));
        }
    });

    const rowOf = (index: number) => {
        const item = itemAt(index);
        return item ? rows.get(item.id) : undefined;
    };
    // Rows still at their content-visibility size estimate would take their real sizes after a scroll and move its
    // target out of view.
    const layAround = (at: number) => {
        const view = scroller?.clientHeight ?? 0;
        const lay = (row: RowState) => {
            paint(row);
            row.li.classList.add('laid');
            return row.li.offsetHeight;
        };
        for (let i = at, below = 0; below < view; i++) {
            const row = rowOf(i);
            if (!row) break;
            below += lay(row);
        }
        for (let i = at - 1, above = 0; above < view; i--) {
            const row = rowOf(i);
            if (!row) break;
            above += lay(row);
        }
    };
    const scrollTo = (index: number, focus: boolean) => {
        const row = rowOf(index);
        if (!row) return;
        layAround(index);
        if (scroller) {
            const bounds = scroller.getBoundingClientRect();
            const item = row.li.getBoundingClientRect();
            scroller.scrollTop += item.top + item.height / 2 - (bounds.top + scroller.clientHeight / 2);
        }
        if (focus) row.li.focus({ preventScroll: true });
    };

    let placed = false;
    const [reach, setReach] = createSignal(FIRST_ROWS / 2);
    const mounted = createMemo(() => {
        const at = untrack(() => props.openedList.at ?? current() ?? 0);
        const within = reach();
        return within >= total() ? items() : items().filter((item) => Math.abs(item.index - at) <= within);
    });
    const widen = () => {
        if (!active) return;
        if (reach() >= total()) {
            setReach(Number.POSITIVE_INFINITY);
            return;
        }
        setReach(reach() * 4);
        requestAnimationFrame(widen);
    };
    createEffect(
        () => [items().length, props.openedList.at ?? current() ?? 0] as const,
        ([count, at]) => {
            if (placed || count === 0) return;
            placed = true;
            scrollTo(at, false);
            // Finish positioning after the owning render has committed all row contents, before its first frame.
            queueMicrotask(() => {
                if (active) scrollTo(at, false);
            });
            paintRest();
            requestAnimationFrame(() => requestAnimationFrame(widen));
        },
    );

    let measuring = false;
    const measure = () => {
        if (measuring) return;
        measuring = true;
        requestAnimationFrame(() => {
            if (!active) return;
            measuring = false;
            const height = scroller?.scrollHeight ?? 0;
            if (height === 0) return;
            const found = matches();
            const marks = new Map<number, boolean>();
            const at = (id: string, isCurrent: boolean) => {
                const row = rows.get(id);
                if (!row || hidden(row.item)) return;
                const top = Math.round((row.li.offsetTop / height) * 1000) / 10;
                marks.set(top, (marks.get(top) ?? false) || isCurrent);
            };
            if (found) for (const id of Object.keys(found)) at(id, false);
            const now = current();
            const currentItem = now === null ? undefined : itemAt(now);
            if (currentItem) at(currentItem.id, true);
            setTicks([...marks].map(([top, isCurrent]) => ({ top, current: isCurrent })));
        });
    };
    createEffect(() => [items(), current()] as const, measure);

    const search = (text: string) => {
        setQuery(text);
        void client.send('swipes.search', { query: text }).then((result) => {
            if (!result.ok) setNotice(result.error);
        });
    };

    const hidden = (item: Item) => {
        const found = matches();
        return found !== null && !(item.id in found);
    };
    const visibleCount = () => {
        const found = matches();
        return found === null ? total() : Object.keys(found).length;
    };

    const [picked, setPicked] = createSignal<number | null>(props.openedList.at ?? null);
    const selected = () => picked() ?? current();
    const select = (text: string) => {
        const n = Number.parseInt(text, 10);
        if (!Number.isInteger(n) || n < 1 || n > total()) {
            if (text.trim() !== '') setNotice(t('Enter a number from 1 to ${0}.').replace('${0}', String(total())));
            return;
        }
        setNotice(null);
        setPicked(n - 1);
        const pickedSwipe = itemAt(n - 1);
        if (pickedSwipe && hidden(pickedSwipe)) search('');
        queueMicrotask(() => scrollTo(n - 1, false));
    };
    const selectedReason = () => {
        const index = selected();
        const item = index === null ? undefined : itemAt(index);
        return item ? cannotGoReason(item, index!) : t('Select one first.');
    };
    const goSelected = () => {
        const index = selected();
        const item = index === null ? undefined : itemAt(index);
        if (item) void go(item, index!);
    };

    const cannotGoReason = (item: Item, index: number): string | null => {
        if (greetingsList) {
            if (list()?.chatOpen !== true) return t('Open a chat with this character first.');
            if (item.inChat === null) return t('The chat can’t show this greeting.');
            return null;
        }
        if (index === current()) return t('Already shown in the chat.');
        return mesId === null ? null : props.old.cantGo(mesId);
    };
    const go = async (item: Item, index: number) => {
        const why = cannotGoReason(item, index);
        if (why !== null) {
            setNotice(why);
            return;
        }
        props.onClose();
        if (greetingsList) await props.old.go(0, { nodeId: item.inChat!.nodeId, card: item.card });
        else await props.old.go(mesId!, { nodeId: item.nodeId, card: item.card });
    };
    const cardOf = (avatar: string | undefined) => list()?.cards.find((card) => card.avatar === avatar);
    const isCardRow = (item: Item) => item.card !== null && cardOf(item.card.avatar) !== undefined;
    const isDefault = (item: Item) => {
        const card = item.card === null ? undefined : cardOf(item.card.avatar);
        return card !== undefined && card.defaultPosition !== null && card.ids[card.defaultPosition] === item.card!.id;
    };
    const reorders = 'message' in props.openedList.target;
    const canReorder = (item: Item) => isCardRow(item) || (reorders && item.nodeId !== null);
    // a card orders its own greetings: a card row moves among its card's rows only
    const reordersWith = (item: Item, other: Item) =>
        reorders ? other.nodeId !== null : isCardRow(other) && other.card!.avatar === item.card?.avatar;
    const canRemove = (item: Item) => !greetingsList && item.nodeId !== null && total() > 1;
    const remove = async (index: number) => {
        if (props.old.confirmRemove()) {
            const answer = await ask(
                { kind: 'confirm', message: t('Delete swipe #${0}?').replace('${0}', String(index + 1)) },
                t,
            );
            if (answer === null || !active) return;
        }
        await props.old.remove(mesId!, index);
    };
    const removeGreeting = async (item: Item) => {
        const sure = await ask({ kind: 'confirm', message: t('Delete this greeting from the card?') }, t);
        const card = item.card!;
        if (sure) await greeting({ op: 'delete', avatar: card.avatar, id: card.id, hash: card.hash });
    };

    const greeting = async (op: GreetingOp, at?: string) => {
        const result = await client.send('swipes.greeting', op);
        const card = cardOf(op.avatar);
        if (!result.ok) {
            const found = (result.outcome as { same?: { id?: unknown; position?: unknown } } | undefined)?.same;
            if (at !== undefined && typeof found?.id === 'number' && typeof found.position === 'number') {
                setNotice(null);
                setSame({ at, avatar: op.avatar, id: found.id, position: found.position });
            } else {
                setNotice(result.error);
            }
            return false;
        }
        setNotice(null);
        if (at !== undefined) clearSame(at);
        if (card) props.old.greetingsChanged(structuredClone(snapshot(card)), result.outcome);
        return true;
    };
    const add = async (text: string) => {
        const avatar = list()?.addsTo ?? null;
        return avatar !== null && text.trim() !== '' && (await greeting({ op: 'add', avatar, text }, ADDING));
    };
    const save = async (item: Item, text: string) => {
        if (text.trim() === '') {
            const sure = await ask({ kind: 'confirm', message: t('This greeting is empty now. Delete it?') }, t);
            if (!sure) return;
        }
        const card = item.card!;
        const op = { op: 'edit', avatar: card.avatar, id: card.id, hash: card.hash, text } as const;
        if (await greeting(op, item.id)) setEditing(null);
    };
    const endEdit = (id: string) => {
        clearSame(id);
        setEditing(null);
    };
    const showSame = (at: string) => {
        const found = same();
        if (found?.at !== at) return;
        if (at === ADDING) clearSame(at);
        else endEdit(at);
        const item = items().find((each) => each.card?.avatar === found.avatar && each.card.id === found.id);
        if (!item) return;
        if (hidden(item)) search('');
        setPicked(item.index);
        queueMicrotask(() => scrollTo(item.index, true));
    };
    const editAt = (item: Item, event: MouseEvent) => {
        if (!isCardRow(item) || editing()?.id === item.id) return;
        const at = props.old.editAt(event, event.currentTarget as HTMLElement);
        if (at !== null) setEditing({ id: item.id, at });
    };
    const setDefault = (item: Item) => {
        const card = item.card!;
        void greeting(
            isDefault(item)
                ? { op: 'undefault', avatar: card.avatar, id: card.id, hash: card.hash }
                : { op: 'default', avatar: card.avatar, id: card.id, hash: card.hash },
        );
    };
    const move = (item: Item, target: Item, side: 'before' | 'after') => {
        if (item.id === target.id) return;
        if (reorders) {
            if (item.nodeId === null || target.nodeId === null) return;
            void client.send('swipes.move', { nodeId: item.nodeId, side, target: target.nodeId }).then((result) => {
                if (!result.ok) return setNotice(result.error);
                setNotice(null);
                const current = (result.outcome as { current?: unknown } | undefined)?.current;
                if (typeof current === 'number' && mesId !== null) props.old.reordered(mesId, current);
            });
            return;
        }
        if (!item.card || !target.card || !reordersWith(item, target)) return;
        void greeting({
            op: 'move',
            avatar: item.card.avatar,
            id: item.card.id,
            hash: item.card.hash,
            side,
            target: target.card.id,
            targetHash: target.card.hash,
        });
    };

    const dragFrom = (item: Item, event: PointerEvent) => {
        const handle = event.currentTarget as HTMLElement;
        handle.setPointerCapture(event.pointerId);
        event.preventDefault();
        const over = (moved: PointerEvent) => {
            const li = document.elementFromPoint(moved.clientX, moved.clientY)?.closest<HTMLElement>('.swipe');
            const id = li?.dataset['id'];
            if (li && id !== undefined) {
                const box = li.getBoundingClientRect();
                setDrop({ id, side: moved.clientY < box.top + box.height / 2 ? 'before' : 'after' });
            }
            const box = scroller?.getBoundingClientRect();
            if (box && scroller) {
                if (moved.clientY < box.top + 40) scroller.scrollBy(0, -20);
                else if (moved.clientY > box.bottom - 40) scroller.scrollBy(0, 20);
            }
        };
        const done = () => {
            handle.removeEventListener('pointermove', over);
            handle.removeEventListener('pointerup', done);
            handle.removeEventListener('pointercancel', cancel);
            const target = drop();
            setDrop(null);
            const to = target && items().find((i) => i.id === target.id);
            if (to) move(item, to, target.side);
        };
        const cancel = () => {
            handle.removeEventListener('pointermove', over);
            handle.removeEventListener('pointerup', done);
            handle.removeEventListener('pointercancel', cancel);
            setDrop(null);
        };
        handle.addEventListener('pointermove', over);
        handle.addEventListener('pointerup', done);
        handle.addEventListener('pointercancel', cancel);
    };
    const handles = new WeakMap<Element, Item>();
    const handled = () => (document.activeElement ? handles.get(document.activeElement) : undefined);
    // `place`: where among the rows that can be reordered the focused handle's row goes, from its index and the last's
    const keyMove = (targetOf: (at: number, last: number) => readonly [number, 'before' | 'after']) => () => {
        const item = handled();
        if (!item) return false;
        const cards = items().filter((i) => i.id === item.id || reordersWith(item, i));
        const [index, side] = targetOf(
            cards.findIndex((i) => i.id === item.id),
            cards.length - 1,
        );
        const target = cards[index];
        if (!target) return false;
        move(item, target, side);
    };
    onSettled(() => {
        if (!scroller) return;
        const category = t('Swipes');
        const moving = (id: string, label: string, key: string, targetOf: Parameters<typeof keyMove>[0]) => ({
            id,
            label,
            category,
            keys: [key],
            when: () => handled() !== undefined,
            run: keyMove(targetOf),
        });
        return commands.register(
            [
                moving('swipes.moveUp', t('Move up'), 'ArrowUp', (at) => [at - 1, 'before']),
                moving('swipes.moveDown', t('Move down'), 'ArrowDown', (at) => [at + 1, 'after']),
                moving('swipes.moveFirst', t('Move to the top'), 'Home', () => [0, 'before']),
                moving('swipes.moveLast', t('Move to the bottom'), 'End', (_, last) => [last, 'after']),
            ],
            { target: scroller },
        );
    });

    const title = () =>
        greetingsList ? t('Greetings') : props.openedList.title !== '' ? props.openedList.title : t('Swipes');
    const counted = () => {
        const one = total() === 1;
        const words = greetingsList
            ? one
                ? t('${0} greeting')
                : t('${0} greetings')
            : one
              ? t('${0} swipe')
              : t('${0} swipes');
        return words.replace('${0}', total().toLocaleString());
    };

    return (
        <dialog
            ref={(el: HTMLDialogElement) => (dialog = el)}
            class="swipes"
            aria-label={title()}
            onCancel={(event) => {
                event.preventDefault();
                props.onClose();
            }}
        >
            <div class="swipes-body">
                <header class="swipes-header">
                    <h3 class="swipes-title">{title()}</h3>
                    <span class="swipes-place" aria-live="polite">
                        <Show when={list()} fallback={t('Loading…')}>
                            <Show when={current() !== null} fallback={counted()}>
                                {t('#${0} of ${1}')
                                    .replace('${0}', ((current() ?? 0) + 1).toLocaleString())
                                    .replace('${1}', total().toLocaleString())}
                            </Show>
                        </Show>
                    </span>
                    <button
                        type="button"
                        class="menu_button swipes-close fa-solid fa-xmark"
                        title={t('Close')}
                        aria-label={t('Close')}
                        onClick={() => props.onClose()}
                    />
                </header>
                <div class="swipes-tools">
                    <input
                        type="search"
                        class="text_pole swipes-search"
                        placeholder={t('Search')}
                        aria-label={t('Search')}
                        value={query()}
                        onInput={(event) => search(event.currentTarget.value)}
                    />
                    <form
                        class="swipes-select"
                        onSubmit={(event) => {
                            event.preventDefault();
                            goSelected();
                        }}
                    >
                        <label class="swipes-select-label">
                            #
                            <input
                                name="n"
                                type="number"
                                inputmode="numeric"
                                min="1"
                                max={total()}
                                class="text_pole swipes-select-n"
                                aria-label={t('Select by number')}
                                value={selected() === null ? '' : selected()! + 1}
                                onInput={(event) => select(event.currentTarget.value)}
                                ref={elementSetup<HTMLInputElement>((field) =>
                                    focusActions.attach(field, { confirm: goSelected }),
                                )}
                            />
                        </label>
                        <button
                            type="submit"
                            class="menu_button swipes-go"
                            aria-disabled={selectedReason() !== null ? 'true' : 'false'}
                            title={selectedReason() ?? undefined}
                        >
                            {greetingsList ? t('Show in chat') : t('Switch')}
                        </button>
                    </form>
                </div>
                <Show when={notice()}>
                    {(text) => (
                        <p class="swipes-notice" role="status">
                            {text()}
                        </p>
                    )}
                </Show>
                <Show when={matches() !== null}>
                    <p class="swipes-found" role="status">
                        <Show
                            when={searching()}
                            fallback={
                                visibleCount() === 0
                                    ? t('Nothing matches.')
                                    : t(visibleCount() === 1 ? '${0} match' : '${0} matches').replace(
                                          '${0}',
                                          String(visibleCount()),
                                      )
                            }
                        >
                            {t('Searching… ${0} of ${1} checked, ${2} found')
                                .replace('${0}', String(props.views.matches()?.checked ?? 0))
                                .replace('${1}', String(props.views.matches()?.total ?? 0))
                                .replace('${2}', String(visibleCount()))}
                        </Show>
                    </p>
                </Show>
                <div class="swipes-frame">
                    {/* A search hides what doesn't match by one class on the list (rows only say they match), so it
                        changes as many rows as it finds, not every row. */}
                    <ol
                        class={['swipes-list', { filtering: matches() !== null }]}
                        ref={(el: HTMLOListElement) => (scroller = el)}
                    >
                        <For each={mounted()}>
                            {(item) => {
                                const surface = createTextSurface();
                                return (
                                    <li
                                        class={[
                                            'swipe',
                                            {
                                                matched: matches()?.[item.id] !== undefined,
                                                current: item.index === current(),
                                                selected: item.index === selected(),
                                                'drop-before': drop()?.id === item.id && drop()?.side === 'before',
                                                'drop-after': drop()?.id === item.id && drop()?.side === 'after',
                                            },
                                        ]}
                                        data-id={item.id}
                                        tabindex="-1"
                                        onClick={(event) => {
                                            if (
                                                !(event.target as HTMLElement).closest(
                                                    'button, textarea, a, [role=button]',
                                                )
                                            )
                                                setPicked(item.index);
                                        }}
                                        ref={register(item, surface)}
                                    >
                                        <div class="swipe-head">
                                            <Show when={canReorder(item)}>
                                                <span
                                                    class="swipe-drag fa-solid fa-grip-vertical"
                                                    role="button"
                                                    tabindex="0"
                                                    title={t('Drag to reorder')}
                                                    aria-label={t('Reorder')}
                                                    onPointerDown={(event) => dragFrom(item, event)}
                                                    ref={elementSetup<HTMLSpanElement>((handle) => {
                                                        handles.set(handle, item);
                                                        return () => {
                                                            handles.delete(handle);
                                                        };
                                                    })}
                                                />
                                            </Show>
                                            <span class="swipe-number">#{item.index + 1}</span>
                                            <Show when={item.index === current()}>
                                                <span class="swipe-badge">
                                                    {greetingsList ? t('Default') : t('Current')}
                                                </span>
                                            </Show>
                                            <Show when={!greetingsList && item.card}>
                                                {(card) => (
                                                    <span class="swipe-badge">
                                                        {t('Card greeting #${0}').replace(
                                                            '${0}',
                                                            String(card().position + 1),
                                                        )}
                                                    </span>
                                                )}
                                            </Show>
                                            <Show when={!greetingsList && item.name}>
                                                <span class="swipe-name">{item.name}</span>
                                            </Show>
                                            <Show when={item.date !== null}>
                                                <span class="swipe-date">{props.old.date(item.date!)}</span>
                                            </Show>
                                            <span class="swipe-size">
                                                {t('${0} chars').replace('${0}', String(item.text.length))}
                                                <Show when={counts()[item.id] !== undefined}>
                                                    {`, ${counts()[item.id]}t`}
                                                </Show>
                                            </span>
                                            <span class="swipe-actions">
                                                <button
                                                    type="button"
                                                    class="swipe-button swipe-go"
                                                    aria-disabled={
                                                        cannotGoReason(item, item.index) !== null ? 'true' : 'false'
                                                    }
                                                    title={cannotGoReason(item, item.index) ?? undefined}
                                                    onClick={() => void go(item, item.index)}
                                                >
                                                    {greetingsList ? t('Show in chat') : t('Switch')}
                                                </button>
                                                <button
                                                    type="button"
                                                    class="swipe-button swipe-copy fa-solid fa-copy"
                                                    title={t('Copy')}
                                                    aria-label={t('Copy')}
                                                    onClick={() => void props.old.copy(item.text)}
                                                />
                                                <Show when={isCardRow(item)}>
                                                    <button
                                                        type="button"
                                                        class={[
                                                            'swipe-button swipe-default fa-star',
                                                            {
                                                                'fa-solid': isDefault(item),
                                                                'fa-regular': !isDefault(item),
                                                            },
                                                        ]}
                                                        title={t('Default greeting')}
                                                        aria-label={t('Default greeting')}
                                                        aria-pressed={isDefault(item) ? 'true' : 'false'}
                                                        onClick={() => setDefault(item)}
                                                    />
                                                    <button
                                                        type="button"
                                                        class="swipe-button swipe-edit fa-solid fa-pencil"
                                                        title={t('Edit')}
                                                        aria-label={t('Edit')}
                                                        onClick={() => setEditing({ id: item.id })}
                                                    />
                                                    <button
                                                        type="button"
                                                        class="swipe-button swipe-delete-greeting danger-button fa-solid fa-trash-can"
                                                        title={t('Delete from card')}
                                                        aria-label={t('Delete from card')}
                                                        onClick={() => void removeGreeting(item)}
                                                    />
                                                </Show>
                                                <Show when={canRemove(item)}>
                                                    <button
                                                        type="button"
                                                        class="swipe-button swipe-delete fa-solid fa-comment-slash"
                                                        title={t('Delete from chat')}
                                                        aria-label={t('Delete from chat')}
                                                        onClick={() => void remove(item.index)}
                                                    />
                                                </Show>
                                            </span>
                                        </div>
                                        <div
                                            class="mes_text swipe-text"
                                            hidden={editing()?.id === item.id}
                                            onClick={(event) => editAt(item, event)}
                                            onDblClick={(event) => editAt(item, event)}
                                        >
                                            <TextSurface
                                                state={surface}
                                                item={item}
                                                old={props.old}
                                                mesId={mesId}
                                                card={valuesCard}
                                            />
                                        </div>
                                        <Show when={editing()?.id === item.id ? editing() : null}>
                                            {(edit) => (
                                                <Editor
                                                    make={(host, changed) =>
                                                        props.old.editor(
                                                            host,
                                                            item,
                                                            mesId,
                                                            valuesCard,
                                                            item.text,
                                                            changed,
                                                        )
                                                    }
                                                    at={edit().at}
                                                    same={sameAt(item.id)}
                                                    onSave={(text) => void save(item, text)}
                                                    onCancel={() => endEdit(item.id)}
                                                    onInput={() => clearSame(item.id)}
                                                    onShowSame={() => showSame(item.id)}
                                                />
                                            )}
                                        </Show>
                                    </li>
                                );
                            }}
                        </For>
                    </ol>
                    <div class="swipes-markers" aria-hidden="true">
                        <For each={ticks()}>
                            {(tick) => (
                                <span
                                    class={['swipes-marker', { current: tick.current }]}
                                    style={{ top: `${tick.top}%` }}
                                />
                            )}
                        </For>
                    </div>
                </div>
                <Show when={list()?.addsTo}>
                    <AddBox
                        onAdd={add}
                        same={sameAt(ADDING)}
                        onInput={() => clearSame(ADDING)}
                        onShowSame={() => showSame(ADDING)}
                    />
                </Show>
            </div>
        </dialog>
    );
}

const ADDING = '\u0000adding';

function SameNote(props: { position: number; onShow: () => void }) {
    const { t } = useUi();
    return (
        <p class="swipes-same" role="status">
            {`${t('Same as greeting')} `}
            <a
                href="#"
                class="swipes-same-link"
                onClick={(event) => {
                    event.preventDefault();
                    props.onShow();
                }}
            >
                {String(props.position + 1)}
            </a>
        </p>
    );
}

function AddBox(props: {
    onAdd: (text: string) => Promise<boolean>;
    same: number | null;
    onInput: () => void;
    onShowSame: () => void;
}) {
    const { focusActions, t } = useUi();
    const [text, setText] = createSignal('');
    const [busy, setBusy] = createSignal(false);
    const submit = async () => {
        if (busy() || text().trim() === '') return;
        setBusy(true);
        try {
            if (await props.onAdd(text())) setText('');
        } finally {
            setBusy(false);
        }
    };
    return (
        <form
            class="swipes-add"
            onSubmit={(event) => {
                event.preventDefault();
                void submit();
            }}
        >
            <textarea
                class="text_pole textarea_compact"
                rows="1"
                placeholder={t('New greeting…')}
                aria-label={t('New greeting')}
                value={text()}
                onInput={(event) => {
                    setText(event.currentTarget.value);
                    props.onInput();
                }}
                ref={elementSetup<HTMLTextAreaElement>((field) =>
                    focusActions.attach(field, {
                        confirm: (event) =>
                            event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey) ? void submit() : false,
                        cancel: () => (text() === '' ? false : void setText('')),
                    }),
                )}
            />
            <button type="submit" class="menu_button" disabled={busy() || text().trim() === ''}>
                {t('Add')}
            </button>
            <Show when={props.same !== null}>
                {
                    <SameNote
                        position={props.same!}
                        onShow={() => {
                            setText('');
                            props.onShowSame();
                        }}
                    />
                }
            </Show>
        </form>
    );
}

function Editor(props: {
    make: (host: HTMLElement, changed: () => void) => EditorOf;
    at?: number | undefined;
    same: number | null;
    onSave: (text: string) => void;
    onCancel: () => void;
    onInput: () => void;
    onShowSame: () => void;
}) {
    const { t } = useUi();
    const host = (<div />) as HTMLDivElement;
    const editor = props.make(host, () => props.onInput());
    onSettled(() => editor.focus(props.at));
    onCleanup(() => editor.stop());
    return (
        <div class="swipe-editor">
            {host}
            <Show when={props.same !== null}>
                <SameNote position={props.same!} onShow={props.onShowSame} />
            </Show>
            <div class="swipe-editor-buttons">
                <button type="button" class="menu_button" onClick={() => props.onSave(editor.text())}>
                    {t('Save')}
                </button>
                <button type="button" class="menu_button" onClick={() => props.onCancel()}>
                    {t('Cancel')}
                </button>
            </div>
        </div>
    );
}
