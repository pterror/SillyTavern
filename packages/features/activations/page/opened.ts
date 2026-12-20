import type { Anchor } from '@st/kit';

/** `message`: the reply's node id. */
export type OpenedPanel = { readonly message: string; readonly anchor?: Anchor | undefined };
