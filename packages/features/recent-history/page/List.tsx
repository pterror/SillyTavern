/** @jsxImportSource @st/kit */
import { createMemo } from 'solid-js';
import { Avatar, DateTime, TreeGrid } from '@st/kit';
import type { MenuAction, TreeRow, Where } from '@st/kit';
import { useTab } from '@st/page/app';
import { chatName } from '@st/protocol';
import type { Chat } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Entry, ListView, Message } from '../protocol.ts';

export type OldPage = {
    // Shows the chat at `nodeId` in the chat tab; `where` `newTab`: kept there, not as a preview tab (a window holds one
    // chat tab). Returns a failure reason, or null.
    go(chat: Chat, nodeId: string, where: Where): Promise<string | null>;
    // Called after a line of `chat` is deleted from recent history; the chat tab redraws it if shown.
    lineDeleted(chat: Chat): void;
    // Resolved animated-thumbnails setting.
    animatedThumbnails(): boolean;
};

/** A line of a chat a row shows: a pinned message, an entry, or one of an entry's other endings (`leaf`). */
export type Line = {
    readonly chat: Chat;
    readonly message: Message;
    readonly bookmark: string | null;
    readonly label: Data | null;
    readonly pinned: boolean;
    readonly current: boolean;
    readonly leaf: boolean;
};

// A row: a line, or the "Show more" row after an entry's endings loaded so far.
type Shown = { line: Line; entry: Entry | null } | { more: Entry };

const joined = (parts: readonly (Text | null)[]): Text | null =>
    parts.reduce<Text | null>(
        (all, part) => (part === null ? all : all === null ? part : text`${all} · ${part}`),
        null,
    );

const nameOf = (chat: Chat): Text => {
    const name = chatName(chat);
    return name === null ? text`Unnamed chat` : text`${name}`;
};

const splitText = (entry: Entry): Text | null => {
    const split = entry.split;
    if (split === null || entry.others === 0) return null;
    const one = entry.others === 1;
    if ('start' in split)
        return one
            ? text`+${entry.others} other ending from the start`
            : text`+${entry.others} other endings from the start`;
    return one
        ? text`+${entry.others} other ending after message ${split.number}`
        : text`+${entry.others} other endings after message ${split.number}`;
};

/**
 * Pinned messages, then entries, in a treegrid: an entry with other endings expands into them, loaded in pages. Opening
 * a row shows its chat there; more entries load as the end comes into view. `actions`: a row's actions besides opening
 * it.
 */
export function History(props: {
    history: ListView;
    showChat: boolean;
    old: OldPage;
    label: Text;
    actions?: ((line: Line) => readonly MenuAction[]) | undefined;
}) {
    const { client } = useTab();
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw text`Not done: ${result.error as Data}`;
    };
    const shown = createMemo(() => {
        const rows = new Map<string, Shown>();
        const top: string[] = [];
        props.history.pinned.forEach((pinned, at) => {
            const id = `pin:${at}`;
            top.push(id);
            rows.set(id, {
                line: { ...pinned, pinned: true, current: false, leaf: false },
                entry: null,
            });
        });
        for (const entry of props.history.entries) {
            const id = `entry:${entry.id}`;
            top.push(id);
            rows.set(id, {
                line: {
                    chat: entry.chat,
                    message: entry.message,
                    bookmark: entry.bookmark,
                    label: entry.label,
                    pinned: false,
                    current: entry.split === null,
                    leaf: false,
                },
                entry,
            });
            const leaves = props.history.leaves[entry.id];
            for (const message of leaves?.messages ?? [])
                rows.set(`leaf:${entry.id}:${message.nodeId}`, {
                    line: {
                        chat: entry.chat,
                        message,
                        bookmark: null,
                        label: null,
                        pinned: false,
                        current: false,
                        leaf: true,
                    },
                    entry: null,
                });
            if (leaves?.more === true) rows.set(`more:${entry.id}`, { more: entry });
        }
        return { rows, top };
    });
    const childrenOf = (entry: Entry): readonly string[] | undefined => {
        if (entry.others === 0) return undefined;
        const leaves = props.history.leaves[entry.id];
        if (leaves === undefined) return [];
        return [
            ...leaves.messages.map((message) => `leaf:${entry.id}:${message.nodeId}`),
            ...(leaves.more ? [`more:${entry.id}`] : []),
        ];
    };
    const row = (id: string): TreeRow => {
        const at = shown().rows.get(id);
        if (at === undefined) return { title: text`` };
        if ('more' in at) return { title: text`Show more` };
        const { line, entry } = at;
        const { chat, message } = line;
        const title =
            joined([
                line.pinned ? text`Pinned` : null,
                props.showChat || line.leaf ? nameOf(chat) : null,
                line.label === null ? null : text`${line.label}`,
                line.current ? text`Now` : null,
                entry === null ? null : splitText(entry),
            ]) ?? nameOf(chat);
        return {
            title,
            picture: line.leaf ? undefined : (
                <Avatar label={nameOf(chat)} of={chat.picture} animated={props.old.animatedThumbnails()} />
            ),
            meta: message.date === null ? undefined : <DateTime at={message.date} />,
            text: message.name === '' ? text`${message.text}` : text`${message.name}: ${message.text}`,
            current: line.current,
            children: entry === null ? undefined : childrenOf(entry),
        };
    };
    let asking = false;
    const more = async () => {
        if (asking) return;
        asking = true;
        try {
            await send('recentHistory.more', {});
        } finally {
            asking = false;
        }
    };
    return (
        <TreeGrid
            label={props.label}
            rows={shown().top}
            row={row}
            expanded={props.history.entries
                .filter((entry) => props.history.leaves[entry.id] !== undefined)
                .map((entry) => `entry:${entry.id}`)}
            onExpand={(id, open) => send('recentHistory.expand', { id: id.slice('entry:'.length), open })}
            onOpen={async (id, where) => {
                const at = shown().rows.get(id);
                if (at === undefined) return;
                if ('more' in at) {
                    await send('recentHistory.moreLeaves', { id: at.more.id });
                    return;
                }
                const rejected = await props.old.go(at.line.chat, at.line.message.nodeId, where);
                if (rejected !== null) throw text`${rejected as Data}`;
            }}
            actions={
                props.actions === undefined
                    ? undefined
                    : (id) => {
                          const at = shown().rows.get(id);
                          return at === undefined || 'more' in at || at.line.leaf ? [] : props.actions!(at.line);
                      }
            }
            onLoadMore={props.history.more ? () => void more() : undefined}
        />
    );
}
