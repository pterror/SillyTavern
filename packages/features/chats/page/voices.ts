import { createMemo } from 'solid-js';
import { voice } from '@st/protocol/voice';
import type { TextVoice, Voice } from '@st/protocol/voice';
import type { Message } from '../protocol.ts';
import { isSameList } from './keyed.ts';
import type { ChatLine } from './line.ts';
import type { MacroScope } from './messages.ts';
import type { RunningReply } from './ports.ts';

const isId = (speaker: string) => /^\d+$/.test(speaker);

/** Whom the names in what the user writes now stand for. */
const TYPED: MacroScope = { speaker: null, persona: null, user: null };

const scopeOf = (message: Message): MacroScope => {
    if (message.role !== 'user')
        return { speaker: message.name, persona: message.authorship?.persona ?? null, user: null };
    if (isId(message.speaker)) return { speaker: null, persona: message.speaker, user: null };
    return { speaker: null, persona: null, user: message.name === '' ? null : message.name };
};

/**
 * How the texts of a line are drawn, `place` naming where it is shown. Each call makes a new voice; two that draw alike
 * are equal by `sameValue`. `loadsOutside`: whether what other sites hold loads in the message, or without one at the
 * end of the line.
 */
export function chatVoices(line: ChatLine, place: string, loadsOutside: (message?: Message) => boolean) {
    const present = createMemo(() => line.present().map((person) => person.avatar), { equals: isSameList });
    const presentWith = (avatar: string | undefined) => {
        const avatars = present();
        return avatar === undefined || avatars.includes(avatar) ? avatars : [...avatars, avatar];
    };
    const drawn = (of: TextVoice): Voice => voice({ place, ...of });
    return {
        /** The avatars of who is present at the message, its speaker included. */
        presentAt: (message: Message) => presentWith(line.speaker(message.speaker)?.avatar),
        message: (message: Message, reads: 'message' | 'reasoning' = 'message') =>
            drawn({
                reads,
                present: presentWith(line.speaker(message.speaker)?.avatar),
                outside: loadsOutside(message),
                generated: message.authorship?.generated,
                names: line.macros(scopeOf(message)),
                entries: reads === 'message' ? line.links(message) : undefined,
                triggers: reads === 'message' ? line.triggers(message) : undefined,
                scope: {
                    history: line.history,
                    ...(message.message === null ? {} : { at: message.message }),
                    ...scopeOf(message),
                },
            }),
        /** `continued`: the message the reply adds to. */
        reply: (reply: RunningReply, continued: Message | null, reads: 'message' | 'reasoning' = 'message') =>
            drawn({
                reads,
                streamed: reads === 'message',
                present: presentWith(reply.speaker?.avatar),
                outside: loadsOutside(),
                generated:
                    continued === null
                        ? [[0, null]]
                        : [...(continued.authorship?.generated ?? []), [continued.text.length, null]],
                names: continued === null ? null : line.macros(scopeOf(continued)),
            }),
        unsent: () =>
            drawn({
                reads: 'message',
                present: presentWith(undefined),
                outside: loadsOutside(),
                names: line.draftMacros(),
                scope: { history: line.history, ...TYPED },
            }),
    };
}
