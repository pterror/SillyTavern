import { actions, BROUGHT_VIEW, queries, VIEW } from './protocol.ts';
import type { BroughtView, Cut, Label, Opener, PanelView, PanelEntry } from './protocol.ts';
import { defineFeature } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { NameStyles } from '@st/protocol/name-styles';

export type Ports = {
    panel(user: User, message: string): Promise<{ entries: PanelEntry[]; cut: Cut[] } | null>;
    /** Those of the entries `message` used at the places `at`. */
    openers(user: User, message: string, at: number[]): Promise<Opener[]>;
    nameStylesOf(context: ViewContext, view: string, things: string[]): Promise<NameStyles>;
};

const thingsOf = (labels: Label[]): string[] => labels.flatMap((label) => (label.thing === null ? [] : [label.thing]));

export function activationsFeature(ports: Ports) {
    /** Session -> message id; entries are dropped in `sessionClosed`. */
    const open = new Map<string, string>();

    const opened = async (context: ViewContext): Promise<PanelView> => {
        const message = open.get(context.session) ?? null;
        const panel = message === null ? null : await ports.panel(context.user, message);
        const entries = panel?.entries ?? [];
        const cut = panel?.cut ?? [];
        const things = thingsOf([...entries, ...cut].flatMap((e) => [e.label, e.world]));
        return { message, entries, cut, nameStyles: await ports.nameStylesOf(context, VIEW, things) };
    };

    const selected = new Map<string, { messages: string[]; replies: string[] }>();
    const brought = async (context: ViewContext): Promise<BroughtView> => {
        const { messages, replies } = selected.get(context.session) ?? { messages: [], replies: [] };
        const chosen = new Set(messages);
        const found = await Promise.all(
            replies.map(async (reply) => {
                const entries = (await ports.panel(context.user, reply))?.entries ?? [];
                if (chosen.has(reply)) return entries;
                return entries.filter((entry) =>
                    entry.keys.some((key) =>
                        key.where.some((where) => 'message' in where && chosen.has(where.message)),
                    ),
                );
            }),
        );
        const byEntry = new Map(found.flat().map((entry) => [entry.open?.entry ?? entry.label.text, entry]));
        const entries = [...byEntry.values()].map(({ label, open }) => ({ label, open }));
        const things = thingsOf(entries.map((entry) => entry.label));
        return { entries, nameStyles: await ports.nameStylesOf(context, BROUGHT_VIEW, things) };
    };

    return defineFeature({
        schemas: actions,
        views: {
            [VIEW]: opened,
            [BROUGHT_VIEW]: brought,
        },
        querySchemas: queries,
        queries: {
            'activations.openers': async ({ user }, { message, at }) => {
                const found = (await ports.openers(user, message, at)).filter((opener) => opener !== null);
                return [...new Map(found.map((opener) => [`${opener.book}:${opener.entry}`, opener])).values()];
            },
        },
        sessionClosed: (session) => {
            selected.delete(session);
            open.delete(session);
        },
        actions: {
            'activations.select': async (context, payload) => {
                selected.set(context.session, payload);
                return { changed: [BROUGHT_VIEW] };
            },
            'activations.open': async (context, { message }) => {
                open.set(context.session, message);
                return { changed: [VIEW] };
            },
            'activations.close': async (context) => {
                open.delete(context.session);
                return { changed: [VIEW] };
            },
        },
    });
}
