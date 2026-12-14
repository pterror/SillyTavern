import { actions, PANEL_VIEW } from './protocol.ts';
import type { PanelView, Topic } from './protocol.ts';
import { defineArea } from '@st/server-ui';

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

export function helpArea() {
    /** By session, until its tab is gone; a tab with none shows the overview. */
    const topics = new Map<string, Topic>();

    return defineArea({
        schemas: actions,
        views: {
            [PANEL_VIEW]: async (context): Promise<PanelView> => ({ topic: topics.get(context.session) ?? 'overview' }),
        },
        sessionClosed: (session) => void topics.delete(session),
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
