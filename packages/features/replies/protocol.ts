import * as v from 'valibot';
import { entityId, messageId } from '@st/protocol';
import type { ActionSchemas } from '@st/protocol';
import { draftChange } from '@st/protocol/documents';
import type { Data } from '@st/protocol/text';

export const RUNNING_VIEW = 'replies.running';
// The requests that gave no reply, on the line the tab is on, oldest first (`Failed[]`). They stay until deleted.
export const FAILED_VIEW = 'replies.failed';

// `message`: the one it was to reply to, or to stand in place of; null for the start. `service`: a `connection/type`.
// `status`: of the HTTP answer; null if none came. `why`: as `Why` in src/model-answer.js.
export type Failed = {
    id: string;
    message: string | null;
    time: number;
    service: string;
    model: string | null;
    status: number | null;
    why: {
        is: 'error' | 'unreachable' | 'broken' | 'blocked' | 'length' | 'ended' | 'empty' | 'other';
        said: string | null;
    };
};

/**
 * Why a prompt was never sent. `overBudget`: what of it is never left out needs `needed` tokens, and `fits` are free;
 * `parts`: the largest of it; `setting`: the one with the context size.
 */
export type Unsent = {
    overBudget: { needed: number; fits: number; parts: { id: string; tokens: number }[]; setting: string } | null;
};

// Replies being generated one after another for the line the tab is on. `asked`: the generation id the page asked with;
// no page has it if none asked. `after`: the message the current reply goes under (`type` `normal`) or in place of, null
// for the start. `into`: the message it is stored as already, because something was said under it. `speaker` and `waiting`: ids of who speaks and of those who speak next, in order. `here`: whether this tab's session asked.
// `text` and `reasoning`: all of the current reply so far, for a continuation with what it is added to; null before the
// model wrote anything. `error`: why it ended without a reply, if that isn't in
// `FAILED_VIEW`; it stays until dismissed or another is started.
// `unsent`: null unless `error` is why nothing was sent to the model.
// `unsaved`: the reply is written but couldn't be stored; that is tried again before another is started.
export type RunningRound = {
    id: string;
    asked: string;
    turn: number;
    type: string;
    after: string | null;
    into: string | null;
    speaker: { id: string; avatar: string; name: string } | null;
    waiting: string[];
    here: boolean;
    text: Data | null;
    reasoning: Data;
    error: Data | null;
    unsent: Unsent | null;
    unsaved: boolean;
};

// `automatic`: whether replies go on by themselves on the line the tab is on.
export type RunningView = { rounds: RunningRound[]; automatic: boolean };

const round = v.pipe(v.string(), v.uuid());
const greeting = v.object({ speaker: entityId, id: v.pipe(v.number(), v.integer(), v.minValue(0)) });

const start = v.object({
    history: entityId,
    // `normal`: a reply under `at`. `regenerate`: in place of the last ones. `swipe`: beside `at`. `continue`: more of it.
    // `impersonate`: the user's next message, which goes with what they typed and isn't stored as one.
    type: v.picklist(['normal', 'regenerate', 'swipe', 'continue', 'impersonate']),
    // A message, or null for the start, where `greeting` is the one shown.
    at: v.nullable(messageId),
    greeting: v.optional(greeting),
    // Who replies, muted or not; left out, whoever the settings choose.
    speaker: v.optional(entityId),
    // What the user says first. A `sendKey` stored before isn't stored again. `draft`: what of it was typed, which
    // leaves the draft as the message is stored.
    message: v.optional(
        v.object({
            text: v.string(),
            sendKey: v.pipe(v.string(), v.uuid()),
            draft: v.optional(
                v.object({
                    owner: v.record(v.string(), v.unknown()),
                    text: v.string(),
                    changes: v.array(draftChange),
                }),
            ),
            // `files` and `media`: what is attached; anything else in it is left out.
            extra: v.optional(v.record(v.string(), v.unknown())),
        }),
    ),
    // The reply the page showed at the end of the line, being written or `unsaved`. If it `hadText`, the message goes under it, and is
    // replied to once it is written; if not, the message goes at `at`, and one reply to all of it is written instead.
    during: v.optional(v.object({ round, turn: v.pipe(v.number(), v.integer(), v.minValue(0)), hadText: v.boolean() })),
});
export type Start = v.InferOutput<typeof start>;

// As `PromptItemization` in src/prompt-itemization.js.
export type Itemization = {
    preset: string | null;
    total: number;
    max_context: number;
    parts: { part: string; tokens: number }[];
    left_out?: { part: string; count: number }[];
    rawPrompt: unknown;
};

const where = { history: entityId, at: v.nullable(messageId), greeting: v.optional(greeting) };

export const queries = {
    // The prompt a reply there would get now, `text` being said first: an `Itemization`.
    'replies.prompt': v.object({ ...where, text: v.optional(v.string()) }),
    // The prompt a stored reply was written with: an `Itemization`.
    'replies.promptOf': v.object({ message: messageId }),
    // What the model's server answered, without the key: text.
    'replies.failedAnswer': v.object({ history: entityId, id: v.pipe(v.string(), v.uuid()) }),
    // What the model answers there to `prompt`. Nothing of it is stored, and it is stopped if the page goes.
    'replies.quiet': v.object({ ...where, prompt: v.string() }),
} satisfies ActionSchemas;
export type Queries = { [T in keyof typeof queries]: v.InferOutput<(typeof queries)[T]> };

export const actions = {
    // Answered once the user's message is stored. Outcome: the round's id, and whether the message was stored; what goes
    // wrong is the round's `error`.
    'replies.start': start,
    'replies.stop': v.object({ round }),
    // An `unsaved` reply is thrown away.
    'replies.dismiss': v.object({ round }),
    'replies.deleteFailed': v.object({
        history: entityId,
        ids: v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.minLength(1)),
    }),
    // Tries again to store the `unsaved` reply.
    'replies.save': v.object({ round }),
    'replies.automatic': v.object({ on: v.boolean() }),
} satisfies ActionSchemas;
