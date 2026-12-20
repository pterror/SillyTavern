import { actions, PREVIEW_VIEW, VIEW } from './protocol.ts';
import type { Cut, Label, PanelView, PanelEntry } from './protocol.ts';
import { defineFeature } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { NameStyles } from '@st/protocol/name-styles';

export type Ports = {
    panel(user: User, message: string): Promise<{ entries: PanelEntry[]; cut: Cut[] } | null>;
    nameStylesOf(context: ViewContext, view: string, things: string[]): Promise<NameStyles>;
};

const thingsOf = (labels: Label[]): string[] => labels.flatMap((label) => (label.thing === null ? [] : [label.thing]));

export function activationsFeature(ports: Ports) {
    /** Session -> message id; entries are dropped in `sessionClosed`. */
    const open = new Map<string, string>();
    const previewed = new Map<string, string>();

    const reader =
        (held: Map<string, string>, view: string) =>
        async (context: ViewContext): Promise<PanelView> => {
            const message = held.get(context.session) ?? null;
            const panel = message === null ? null : await ports.panel(context.user, message);
            const entries = panel?.entries ?? [];
            const cut = panel?.cut ?? [];
            const things = thingsOf([...entries, ...cut].flatMap((e) => [e.label, e.world]));
            return { message, entries, cut, nameStyles: await ports.nameStylesOf(context, view, things) };
        };

    return defineFeature({
        schemas: actions,
        views: { [VIEW]: reader(open, VIEW), [PREVIEW_VIEW]: reader(previewed, PREVIEW_VIEW) },
        sessionClosed: (session) => {
            open.delete(session);
            previewed.delete(session);
        },
        actions: {
            'activations.open': async (context, { message }) => {
                open.set(context.session, message);
                return { changed: [VIEW] };
            },
            'activations.close': async (context) => {
                open.delete(context.session);
                return { changed: [VIEW] };
            },
            // The answer carries PREVIEW_VIEW (`opensViews`); the page reads it once answered.
            'activations.preview': async (context, { message }) => {
                previewed.set(context.session, message);
                return { changed: [], opensViews: [PREVIEW_VIEW] };
            },
        },
    });
}
