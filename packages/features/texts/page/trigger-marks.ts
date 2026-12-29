import type { Range } from '@pterror/interact-text/viewer';
import { TRIGGER_MARK_CLASS, TRIGGER_MARK_EARLIER_CLASS } from '@st/protocol/name-styles';
import type { TriggerWords } from '@st/protocol/voice';

/**
 * On the element of words that set off lorebook entries: the reply is in `data-lore-reply`, and which of the entries it
 * used in `data-lore`, by their places among them. The user's custom CSS finds it by this name.
 */
export const TRIGGER_WORDS = 'lore-mark';

/** The words in a text that set off lorebook entries, drawn with the user's mark. */
export const triggerMarks = (text: string, triggers: readonly TriggerWords[]): Range[] =>
    triggers
        .filter(({ to }) => to <= text.length)
        .map(({ from, to, reply, entries, isLatest }) => ({
            from,
            to,
            class: `${TRIGGER_WORDS} ${TRIGGER_MARK_CLASS}${isLatest ? '' : ` ${TRIGGER_MARK_EARLIER_CLASS}`}`,
            attributes: { 'data-lore': entries.join(' '), 'data-lore-reply': reply, tabindex: '0' },
        }));

/** What an element made of `triggerMarks` says. */
export const triggeredAt = (mark: HTMLElement): { reply: string; entries: number[]; isLatest: boolean } => ({
    reply: mark.dataset['loreReply'] ?? '',
    entries: (mark.dataset['lore'] ?? '').split(' ').filter(Boolean).map(Number),
    isLatest: !mark.classList.contains(TRIGGER_MARK_EARLIER_CLASS),
});
