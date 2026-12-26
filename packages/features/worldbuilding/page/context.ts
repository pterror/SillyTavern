import { createContext, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { ActionResult } from '@st/page/client';
import type { OverviewLayout, BacklinksViewport } from '../protocol.ts';
import type { DragControl } from './Drag.tsx';
import type { Edited, EntryEditPayload } from './conflict.tsx';
import type { TextField } from './local-drafts.ts';

export type Wb = {
    // A refusal is shown on the page and also returned.
    act(type: string, payload: unknown, file?: File): Promise<ActionResult>;
    // Entry edit against the version in `payload`; see `editEntry`.
    edit(type: string, payload: EntryEditPayload, text?: TextField): Promise<Edited>;
    // Whether edits of the open entry leave the other worlds it is in as they are.
    onlyHere: Accessor<boolean>;
    setOnlyHere(onlyHere: boolean): void;
    layout: Accessor<OverviewLayout>;
    // Initial top-level read for a newly shown world.
    overviewWindow: Accessor<{ layout: OverviewLayout; ahead: number }>;
    backlinks: Accessor<BacklinksViewport>;
    open(entry: string): void;
    failed(why: string): void;
    // Says `notice` with an Undo button that calls `undo`.
    showUndo(notice: string, undo: () => void): void;
    drag: DragControl;
};

const WbContext = createContext<Wb>();

export const WbProvider = WbContext;

export function useWb(): Wb {
    return useContext(WbContext);
}
