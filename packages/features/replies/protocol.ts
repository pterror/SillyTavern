import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';

export const RUNNING_VIEW = 'replies.running';

// Replies being generated one after another in the tab's chat. `asked`: the generation id the page asked with; no page
// has it if none asked. `after`: the message the current reply goes under or in place of, null until known or when it
// starts the chat. `speaker` and `waiting`: ids of who speaks and of those who speak next, in order. `here`: whether this tab's session asked.
export type RunningRound = {
    id: string;
    asked: string;
    turn: number;
    type: string;
    after: string | null;
    speaker: { id: string; avatar: string; name: string } | null;
    waiting: string[];
    here: boolean;
};

// `automatic`: whether replies go on by themselves in the tab's chat.
export type RunningView = { rounds: RunningRound[]; automatic: boolean };

export const actions = {
    'replies.stop': v.object({ round: v.pipe(v.string(), v.uuid()) }),
    'replies.automatic': v.object({ on: v.boolean() }),
} satisfies ActionSchemas;
