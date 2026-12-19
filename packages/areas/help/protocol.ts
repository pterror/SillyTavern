import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

export const PAGE: PageSpec = { id: 'help', actsOnChat: false };

export const PANEL_VIEW = 'help.panel';

/** Panel display order. */
export const TOPICS = ['overview', 'format', 'hotkeys'] as const;

export type Topic = (typeof TOPICS)[number];

export type PanelView = { topic: Topic };

export const actions = {
    /** `name`: topic id or alias; unknown names open the overview. */
    'help.open': v.object({ name: v.string() }),
    'help.setTopic': v.object({ topic: v.picklist(TOPICS) }),
} satisfies ActionSchemas;
