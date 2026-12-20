import * as v from 'valibot';
import { actions, PANEL_VIEW, TOPICS } from './protocol.ts';
import type { PanelView, Topic } from './protocol.ts';
import { defineFeature, sessionState } from '@st/server-ui';

const NAMES: Record<Topic, readonly string[]> = {
    overview: ['help'],
    format: ['formatting', 'formats', 'chat formatting', '2'],
    hotkeys: ['hotkey', '3'],
};

export function topicNamed(name: string): Topic {
    const key = name.trim().toLowerCase();
    for (const [topic, names] of Object.entries(NAMES) as [Topic, readonly string[]][]) {
        if (topic === key || names.includes(key)) return topic;
    }
    return 'overview';
}

export function helpFeature() {
    // Unset: the view falls back to 'overview'.
    const topics = sessionState('help', v.picklist(TOPICS));

    return defineFeature({
        schemas: actions,
        views: {
            [PANEL_VIEW]: async (context): Promise<PanelView> => ({ topic: topics.get(context.session) ?? 'overview' }),
        },
        state: topics,
        actions: {
            'help.open': async (context, { name }) => {
                topics.set(context.session, topicNamed(name));
                return { changed: [PANEL_VIEW], opensViews: [PANEL_VIEW] };
            },
            'help.setTopic': async (context, { topic }) => {
                topics.set(context.session, topic);
                return { changed: [PANEL_VIEW] };
            },
        },
    });
}
