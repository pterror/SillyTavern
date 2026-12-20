import { createMemo } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { Client } from '@st/page/client';

// Undefined until an action opens the view; reading never opens it.
export const loadedView = <T>(client: Client, key: string): Accessor<T | undefined> =>
    createMemo(() => (client.version(key) > 0 ? client.view<T>(key)() : undefined));

// Opens the view if this tab doesn't hold it yet.
export const openedView = <T>(client: Client, key: string): Accessor<T | undefined> => client.view<T>(key);
