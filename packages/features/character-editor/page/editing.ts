import type { UndoScopes } from '@st/kit';
import type { AppClient } from '@st/page/app';
import type { HeldEdit } from '@st/page/held-edit';
import type { FieldWriter } from '@st/page/shared-document';
import type { Text } from '@st/protocol/text';
import type { NameValues } from '@st/protocol/voice';
import type { Part } from '../protocol.ts';
import type { Ports } from './ports.ts';

// What the parts of one editor share. `client`: the tab's, its sends tracked so creating waits for them. `scopes`:
// the part focus is in, which the page's undo and redo act on; `touched`: `part` changed, which they act on while
// focus is in no part. `writers`: those of the texts by part, for undo to know what editing it is in. `canceled`: told the
// `EditCanceled` of an editing canceled. `writing`: a field writer's run, which undo and redo wait for. `failed`: why something done in the background didn't happen, shown in the page's status.
export type Editing = {
    // Its id, or `NEW_CHARACTER`.
    readonly character: string;
    readonly client: AppClient;
    readonly ports: Ports;
    readonly page: string;
    readonly scopes: UndoScopes<Part>;
    readonly touched: (part: Part) => void;
    readonly name: HeldEdit;
    // What the names in the card's texts stand for now, for `cardVoice`; null until the server said.
    readonly names: () => NameValues | null;
    readonly writers: Map<Part, FieldWriter>;
    readonly canceled: (outcome: unknown) => void;
    readonly undo: () => void;
    readonly redo: () => void;
    readonly track: (run: Promise<unknown>) => void;
    readonly writing: (run: Promise<void>) => void;
    readonly failed: (why: Text) => void;
};
