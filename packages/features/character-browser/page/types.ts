import type { TagChip } from '@st/page/tags';
import type { Named } from '@st/page/name';

/** Snapshot of the repository's latest server answer; not a second character store. */
export type Row = {
    id: string;
    entity: string;
    type: 'character' | 'group' | 'folder';
    name: string;
    thing: string;
    /** Its content can't be read; `name` is empty if that can't be read either. */
    damaged?: boolean;
    image: string;
    favorite: boolean;
    description: string;
    version: string;
    creator?: string;
    auxiliary?: string;
    filename: string;
    position: number;
    count: string;
    /** A folder whose characters are listed outside it too. */
    open?: boolean;
    members: Named[];
    tags: TagChip[];
    groupAvatar?: { images: string[]; custom: boolean };
    member?: { disabled: boolean; queue: number; existingGroup: boolean };
};
// `folder`: the folder the list shows; absent outside a folder.
export type BrowserView = {
    rows: Row[];
    page: number;
    size: number;
    total: number;
    approximate: boolean;
    folder?: { name: string; thing: string };
};
export type OldPage = {
    page(this: void, page: number): Promise<void>;
    size(size: number): Promise<void>;
    // Shows the list outside folders again.
    leaveFolder(this: void): void;
};

export type MemberAction = 'add' | 'remove' | 'enable' | 'disable' | 'up' | 'down' | 'view' | 'speak';
export type MemberPorts = { action(this: void, id: string, action: MemberAction): Promise<void> };
