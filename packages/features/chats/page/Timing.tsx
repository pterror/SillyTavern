/** @jsxImportSource @st/kit */
import { Badge, Dialog, Facts, Show } from '@st/kit';
import type { Fact, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Message } from '../protocol.ts';
import type { ChatPage } from './model.ts';

// As `ModelAnswer.timing` and `ModelAnswer.usage` (src/model-answer.js) give them.
type Timing = { sent: number; first: number | null; done: number };
type Usage = Record<string, unknown>;
type Count = { path: string; value: number | string };

// By where services have them; what isn't here is shown under the service's own name.
// The last of three of them are the app's own names, in replies stored before it kept all counts as sent.
const PROMPT = ['promptTokenCount', 'prompt_tokens', 'input_tokens', 'prompt'];
const CACHED = ['cachedContentTokenCount', 'prompt_tokens_details.cached_tokens', 'cache_read_input_tokens'];
const THINKING = ['thoughtsTokenCount', 'completion_tokens_details.reasoning_tokens', 'thinking'];
const REPLY = ['candidatesTokenCount', 'completion_tokens', 'output_tokens', 'reply'];
const LABELS = new Map<string, Text>([
    ...PROMPT.map((path) => [path, text`Prompt Tokens`] as const),
    ...CACHED.map((path) => [path, text`Cached Tokens`] as const),
    ...THINKING.map((path) => [path, text`Thinking Tokens`] as const),
    ...REPLY.map((path) => [path, text`Reply Tokens`] as const),
    ['toolUsePromptTokenCount', text`Tool Tokens`],
    ['totalTokenCount', text`Total Tokens`],
    ['total_tokens', text`Total Tokens`],
    ['tools', text`Tool Tokens`],
    ['total', text`Total Tokens`],
]);
// Those Google leaves out where it has none to tell: that it did says something too.
const GOOGLE = [
    'promptTokenCount',
    'cachedContentTokenCount',
    'thoughtsTokenCount',
    'candidatesTokenCount',
    'totalTokenCount',
];

/** Every number and word in `value`, by the path to it. */
const countsIn = (value: unknown, path = ''): Count[] => {
    if (typeof value === 'number' || typeof value === 'string') return [{ path, value }];
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, each]) => countsIn(each, path === '' ? key : `${path}.${key}`));
};
const isGoogle = (usage: Usage) => 'promptTokenCount' in usage;
const shownCount = (value: number | string | undefined) =>
    value === undefined ? text`Not sent` : typeof value === 'number' ? text`${value}` : text`${value as Data}`;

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
                    const times =
                        first === null
                            ? text`Sent after ${seconds(sent)}s`
                            : text`Sent after ${seconds(sent)}s, answer began ${seconds(first - sent)}s later, written in ${seconds(done - first)}s`;
                    const usage = usageOf(props.message);
                    if (usage === null) return times;
                    const found = countsIn(usage);
                    let said = times;
                    const add = (name: Text, paths: readonly string[]) => {
                        const value = found.find(({ path }) => paths.includes(path))?.value;
                        if (typeof value === 'number') said = text`${said}; ${name} ${value}`;
                        else if (isGoogle(usage)) said = text`${said}; ${name} not sent`;
                    };
                    add(text`prompt tokens`, PROMPT);
                    add(text`cached`, CACHED);
                    add(text`thinking`, THINKING);
                    add(text`reply`, REPLY);
                    return said;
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
            const counts = countsIn(usage);
            const missing = isGoogle(usage) ? GOOGLE.filter((path) => !counts.some((each) => each.path === path)) : [];
            for (const { path, value } of counts)
                made.push({ label: LABELS.get(path) ?? text`${path as Data}`, value: shownCount(value) });
            for (const path of missing) made.push({ label: LABELS.get(path)!, value: shownCount(undefined) });
            const count = (path: string) => (typeof usage[path] === 'number' ? usage[path] : 0);
            const rest =
                count('totalTokenCount') -
                count('promptTokenCount') -
                count('candidatesTokenCount') -
                count('thoughtsTokenCount') -
                count('toolUsePromptTokenCount');
            if (rest > 0) made.push({ label: text`Unaccounted Tokens`, value: text`${rest}` });
        }
        return made;
    };
    return (
        <Dialog title={text`Reply Time`} onClose={props.onClose}>
            <Facts facts={facts()} />
        </Dialog>
    );
}
