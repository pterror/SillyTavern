import { snapshot } from 'solid-js';
import type { Setter } from 'solid-js';
import { anchorOf } from '@st/kit/host';
import type { Client } from '@st/page/client';
import { PREVIEW_VIEW } from '../protocol.ts';
import type { PanelView } from '../protocol.ts';
import type { OpenedPanel } from '../page/opened.ts';

// The activations panel as legacy code opens it, against an element of its own.
export function activationsCompat(client: Client, setOpenedPanel: Setter<OpenedPanel | null>) {
    const held = (message: string) => {
        const now = client.version(PREVIEW_VIEW) > 0 ? client.view<PanelView>(PREVIEW_VIEW)() : undefined;
        return now && now.message === message ? (structuredClone(snapshot(now)) as PanelView) : null;
    };
    const preview = async (message: string): Promise<PanelView | null> => {
        const previewPanel = await client.send('activations.preview', { message });
        return previewPanel.ok ? held(message) : null;
    };
    return {
        open: (message: string, anchor?: HTMLElement) => {
            setOpenedPanel(anchor ? { message, anchor: anchorOf(anchor) } : { message });
        },
        close: () => {
            setOpenedPanel(null);
        },
        preview,
    };
}

export type ActivationsCompat = ReturnType<typeof activationsCompat>;
