import type { TagChip } from '@st/page/tags';

export type Row = {
    /** `rowId`. */
    readonly id: string;
    readonly entity: string;
    readonly type: 'character' | 'folder';
    /** Empty if it can't be read. */
    readonly name: string;
    readonly thing: string;
    /** Its content can't be read. */
    readonly damaged: boolean;
    readonly image: string;
    readonly favorite: boolean;
    readonly description: string;
    /** Beside the name: the creator or the version. */
    readonly auxiliary: string;
    readonly file: string;
    readonly position: number;
    readonly count: string;
    /** A folder whose characters are listed outside it too. */
    readonly open: boolean;
    readonly tags: readonly TagChip[];
    /** Pictures of a folder's first characters. */
    readonly collage: readonly string[];
};
export type BrowserView = {
    readonly rows: readonly Row[];
    readonly page: number;
    readonly size: number;
    readonly total: number;
    readonly approximate: boolean;
    /** The one the list shows. */
    readonly folder: { name: string; thing: string } | null;
};
export type Browser = {
    view: () => BrowserView;
    /** Another page is on its way. */
    busy: () => boolean;
};
export type PagePorts = {
    page(this: void, page: number): void;
    size(this: void, size: number): void;
    /** Shows the list outside folders again. */
    leaveFolder(this: void): void;
};
