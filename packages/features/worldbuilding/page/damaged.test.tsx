import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { Client } from '@st/page/client';
import type { AxisCell, DamagedEntryCell, EntryCell, OpenWorldView } from '../protocol.ts';
import { Axes } from './Axes.tsx';
import { Cells } from './Cards.tsx';
import type { CardActions } from './Cards.tsx';
import { WbProvider } from './context.ts';
import type { Wb } from './context.ts';
import { DamagedEntryPage } from './Entry.tsx';
import { EntryRows } from './Rows.tsx';
import type { RowsContext } from './Rows.tsx';

const TEXT = "This entry is damaged and can't be read.";

const good = (entry: string, name: string): EntryCell => ({
    cell: 'entry',
    occurrence: entry,
    entry,
    entryKey: entry,
    label: { thing: entry, text: name, labelKind: 'name' },
    picture: null,
    title: name,
    text: `${name} is here.`,
    textCut: false,
    keys: [],
    names: [name],
    relations: [],
    groupingKindRelationsTargetingThis: 0,
    alreadyOpenAbove: false,
    region: [],
});

const damaged = (entry: string, name: string | null, region: EntryCell[] = []): DamagedEntryCell => ({
    cell: 'damagedEntry',
    occurrence: entry,
    entry,
    entryKey: entry,
    label: name === null ? null : { thing: entry, text: name, labelKind: 'name' },
    groupingKindRelationsTargetingThis: region.length,
    alreadyOpenAbove: false,
    region,
});

function draw(view: () => JSX.Element) {
    const client = { view: () => () => undefined, version: () => 0 } as unknown as Client;
    const wb = {
        open: () => {},
        drag: { press: () => {}, moves: () => false, clickIsDrop: () => false, activeDrag: () => null },
    } as unknown as Wb;
    const host = document.createElement('div');
    document.body.append(host);
    render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'tab',
                        session: () => 'page',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <WbProvider value={wb}>{view()}</WbProvider>
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    return host;
}

const actions: CardActions = { open: () => {}, searchIn: () => {}, grouping: () => null, book: () => '1' };

const inOrder = (host: HTMLElement, ...parts: string[]) => {
    const at = parts.map((part) => host.textContent.indexOf(part));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
};

const CONTROLS = 'button, input, [data-entry], [data-pick]';

test('shows a damaged entry between good cards, with its name and no actions', () => {
    const host = draw(() => (
        <Cells cells={[good('1', 'Ada'), damaged('2', 'Bo'), good('3', 'Cy')]} region={null} actions={actions} />
    ));
    inOrder(host, 'Ada', 'Bo', TEXT, 'Cy');
    const cards = host.querySelectorAll('.wb-card');
    expect(cards).toHaveLength(3);
    expect(cards[1]?.querySelectorAll(CONTROLS)).toHaveLength(0);
});

test('shows a damaged entry without a readable name, over the entries related to it', () => {
    const host = draw(() => <Cells cells={[damaged('2', null, [good('4', 'Dee')])]} region={null} actions={actions} />);
    inOrder(host, TEXT, 'Dee');
    expect(host.querySelector('.wb-card-name')?.textContent).toBe('Dee');
});

test('shows a damaged entry as a row in its place', () => {
    const context = {
        book: '1',
        fields: [],
        selection: null,
        pick: { isSelected: () => false, enter: () => {}, press: () => {}, click: () => false },
        reorders: null,
        open: () => {},
    } as unknown as RowsContext;
    const host = draw(() => (
        <>
            {[good('1', 'Ada'), damaged('2', 'Bo', [good('4', 'Dee')]), good('3', 'Cy')].map((cell) => (
                <EntryRows cell={cell} depth={0} context={context} />
            ))}
        </>
    ));
    inOrder(host, 'Ada', 'Bo', TEXT, 'Dee', 'Cy');
    const rows = host.querySelectorAll('.wb-tr');
    expect(rows).toHaveLength(4);
    expect(rows[1]?.querySelectorAll(CONTROLS)).toHaveLength(0);
});

test('shows a damaged entry in a board cell', () => {
    const inCell = <Cell extends object>(cell: Cell) => ({ ...cell, inCell: true, region: [] });
    const cell: AxisCell = {
        column: 0,
        row: null,
        entries: [inCell(good('1', 'Ada')), inCell(damaged('2', 'Bo')), inCell(good('3', 'Cy'))],
        count: 3,
        capped: false,
        more: false,
    };
    const header = { kindName: 'in', target: null, targetDeleted: false, count: 3, capped: false, drops: false };
    const host = draw(() => (
        <Axes
            axes={{ book: '1', columns: [{ ...header, item: { kind: '1', is: 'any' } }], rows: [], cells: [cell] }}
            onChange={() => {}}
            hover={undefined}
        />
    ));
    inOrder(host, 'Ada', 'Bo', TEXT, 'Cy');
    expect(host.querySelector('.wb-card-deleted')?.querySelectorAll(CONTROLS)).toHaveLength(0);
});

test('opens a damaged entry with only the way back to its world', () => {
    let back = 0;
    const world: Pick<OpenWorldView, 'name'> = { name: 'Harbor' };
    const host = draw(() => (
        <DamagedEntryPage
            entry={{
                book: '1',
                entry: '2',
                deleted: false,
                damaged: true,
                label: { thing: '2', text: 'Bo', labelKind: 'name' },
            }}
            worldName={world.name}
            onWorld={() => back++}
        />
    ));
    inOrder(host, 'Harbor', 'Bo', TEXT);
    const buttons = host.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(back).toBe(1);
});
