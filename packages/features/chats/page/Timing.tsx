/** @jsxImportSource @st/kit */
import { Badge, Dialog, Facts, Show } from '@st/kit';
import type { Fact, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { Message } from '../protocol.ts';
import type { ChatPage } from './model.ts';

// As `ModelAnswer.timing` and `ModelAnswer.usage` (src/model-answer.js) give them.
type Timing = { sent: number; first: number | null; done: number };
type Usage = Partial<Record<'prompt' | 'reply' | 'thinking' | 'tools' | 'total', number>>;

const timingOf = (message: Message | null) => (message?.extra['reply_timing'] as Timing | undefined) ?? null;
const usageOf = (message: Message | null) => (message?.extra['token_usage'] as Usage | undefined) ?? null;
const seconds = (ms: number) => (ms / 1000).toFixed(1) as Data;

/** How long the reply took; a press shows where the time went, and the tokens the service counted. */
export function TimeBadge(props: { page: ChatPage; message: Message | null }): View {
    return (
        <Show when={timingOf(props.message)}>
            {(timing) => {
                const label = () => {
                    const { sent, first, done } = timing();
                    return first === null
                        ? text`Sent after ${seconds(sent)}s`
                        : text`Sent after ${seconds(sent)}s, answer began ${seconds(first - sent)}s later, written in ${seconds(done - first)}s`;
                };
                return (
                    <Badge
                        of="time"
                        cssName="mes_timer"
                        text={text`${seconds(timing().done)}s`}
                        press={{
                            label: label(),
                            onPress: () => props.page.open({ is: 'timing', message: props.message! }),
                        }}
                    />
                );
            }}
        </Show>
    );
}

export function TimingDialog(props: { message: Message; onClose: () => void }): View {
    const facts = (): Fact[] => {
        const made: Fact[] = [];
        const timing = timingOf(props.message);
        if (timing) {
            const { sent, first, done } = timing;
            made.push({ label: text`Until Sent`, value: text`${seconds(sent)}s` });
            if (first !== null)
                made.push(
                    { label: text`Until Answer Began`, value: text`${seconds(first - sent)}s` },
                    { label: text`Writing`, value: text`${seconds(done - first)}s` },
                );
            made.push({ label: text`Total Time`, value: text`${seconds(done)}s` });
        }
        const usage = usageOf(props.message);
        if (usage) {
            const { prompt, reply, thinking, tools, total } = usage;
            const tokens = (label: Fact['label'], count: number | undefined) => {
                if (count !== undefined) made.push({ label, value: text`${count}` });
            };
            tokens(text`Prompt Tokens`, prompt);
            tokens(text`Reply Tokens`, reply);
            made.push({
                label: text`Thinking Tokens`,
                value: thinking === undefined ? text`Not reported` : text`${thinking}`,
            });
            tokens(text`Tool Tokens`, tools);
            tokens(text`Total Tokens`, total);
            if (total !== undefined && prompt !== undefined && reply !== undefined) {
                // Where `reply` has the thinking in it, this comes to less than nothing.
                const rest = total - prompt - reply - (thinking ?? 0) - (tools ?? 0);
                if (rest > 0) made.push({ label: text`Unaccounted Tokens`, value: text`${rest}` });
            }
        }
        return made;
    };
    return (
        <Dialog title={text`Reply Time`} onClose={props.onClose}>
            <Facts facts={facts()} />
        </Dialog>
    );
}
