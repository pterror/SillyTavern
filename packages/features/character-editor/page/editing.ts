import type { AppClient } from '@st/page/app';
import type { Text } from '@st/protocol/text';
import type { Part } from '../protocol.ts';
import type { OldPage } from './ports.ts';

// What the parts of one editor share. `client`: the tab's, its sends tracked so creating waits for them. `touched`:
// the user is at `part`, which the page's undo and redo then act on. `failed`: why something done in the background
// didn't happen, shown in the page's status.
export type Editing = {
    readonly avatar: string;
    readonly client: AppClient;
    readonly old: OldPage;
    readonly page: string;
    readonly touched: (part: Part) => void;
    readonly undo: () => void;
    readonly redo: () => void;
    readonly track: (run: Promise<unknown>) => void;
    readonly failed: (why: Text) => void;
};
