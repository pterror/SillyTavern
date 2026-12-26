import type { Voice } from '@st/protocol/voice';
import { messageVoice } from '../protocol.ts';
import type { Message, MessageVoice } from '../protocol.ts';
import type { ChatLine } from './line.ts';
import type { RunningReply } from './ports.ts';

const isId = (speaker: string) => /^\d+$/.test(speaker);

/**
 * How the texts of a chat are drawn, `place` naming where the chat is shown. Two voices that draw alike are equal by
 * `sameVoice`, as each call makes a new one. `loadsOutside`: whether what other sites hold loads in the message, or
 * without one at the end of the line.
 */
export function chatVoices(line: ChatLine, place: string, loadsOutside: (message?: Message) => boolean) {
    const presentWith = (avatar: string | undefined) => {
        const avatars = line.present().map((person) => person.avatar);
        return avatar === undefined || avatars.includes(avatar) ? avatars : [...avatars, avatar];
    };
    const scopeOf = (message: Message) => {
        const played = message.role === 'user' && isId(message.speaker) ? message.speaker : null;
        return message.role === 'user'
            ? { speaker: null, persona: played, user: played === null && message.name !== '' ? message.name : null }
            : { speaker: message.name, persona: message.authorship?.persona ?? null, user: null };
    };
    const macrosOf = (message: Message): MessageVoice['macros'] => {
        const scope = scopeOf(message);
        return (
            line
                .macros()
                .find(
                    ({ speaker, persona, user }) =>
                        speaker === scope.speaker && persona === scope.persona && user === scope.user,
                ) ?? null
        );
    };
    const drawn = (of: Omit<MessageVoice, 'chat'>): Voice => messageVoice({ chat: place, ...of });
    return {
        message: (message: Message, part: MessageVoice['part'] = 'text') =>
            drawn({
                part,
                present: presentWith(line.speaker(message.speaker)?.avatar),
                outside: loadsOutside(message),
                generated: message.authorship?.generated ?? [],
                macros: macrosOf(message),
                entries: part === 'text' ? line.links(message) : [],
                written: {
                    history: line.history,
                    ...(message.message === null ? {} : { at: message.message }),
                    ...scopeOf(message),
                },
            }),
        /** `continued`: the message the reply adds to. */
        reply: (reply: RunningReply, continued: Message | null, part: MessageVoice['part'] = 'text') =>
            drawn({
                part,
                streamed: part === 'text',
                present: presentWith(reply.speaker?.avatar),
                outside: loadsOutside(),
                generated:
                    continued === null
                        ? [[0, null]]
                        : [...(continued.authorship?.generated ?? []), [continued.text.length, null]],
                macros: continued === null ? null : macrosOf(continued),
            }),
        unsent: () =>
            drawn({
                part: 'text',
                present: presentWith(undefined),
                outside: loadsOutside(),
                generated: [],
                macros: line.draftMacros(),
                written: { history: line.history, speaker: null, persona: null, user: null },
            }),
    };
}

export const sameVoice = (a: Voice, b: Voice) => JSON.stringify(a) === JSON.stringify(b);
