import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

export const PAGE: PageSpec = { id: 'help', actsOnChat: false };

export const PANEL_VIEW = 'help.panel';

/** In the order the panel lists them. */
export const TOPICS = ['overview', 'format', 'hotkeys'] as const;

export type Topic = (typeof TOPICS)[number];

export type PanelView = { open: false } | { open: true; topic: Topic };

export const actions = {
    /** `name`: a topic's id or one of its other names; any other opens the overview */
    'help.open': v.object({ name: v.string() }),
    'help.setTopic': v.object({ topic: v.picklist(TOPICS) }),
    'help.close': v.object({}),
} satisfies ActionSchemas;
