/** @jsxImportSource @st/kit */
import { Button, Dialog, Facts, Note, Section, Show, Stack, Status, TextEditor } from '@st/kit';
import type { View } from '@st/kit';
import { createSignal, onCleanup, untrack } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { textOf } from './model.ts';
import type { ChatPage } from './model.ts';
import type { PromptShown } from './ports.ts';

// By `PromptPartName` in src/prompt-itemization.js.
const PARTS: Record<string, Text> = {
    main: text`Main prompt`,
    system_prompt: text`System prompt`,
    story_string: text`Story string`,
    description: text`Description`,
    personality: text`Personality`,
    scenario: text`Scenario`,
    persona: text`Persona description`,
    world_info: text`Lorebooks`,
    examples: text`Example dialogues`,
    chat_start: text`Chat start markers`,
    chat_history: text`Messages`,
    injections: text`Put among the messages`,
    post_history: text`Post-history instructions`,
    auxiliary: text`Auxiliary prompt`,
    nudge: text`Nudges`,
    impersonate: text`Impersonation prompt`,
    extensions: text`Extensions`,
    summary: text`Summary`,
    authors_note: text`Notes`,
    bias: text`Prompt bias`,
    other_prompts: text`Other prompts`,
};

/** A prompt, sent or about to be, with what its tokens went to. */
export function Prompt(props: {
    page: ChatPage;
    title: Text;
    load: () => Promise<PromptShown>;
    onClose: () => void;
}): View {
    const [shown, setShown] = createSignal<PromptShown | null>(null);
    const [failure, setFailure] = createSignal<Text | null>(null);
    let isOpen = true;
    onCleanup(() => {
        isOpen = false;
    });
    void untrack(() => props.load()).then(
        (prompt) => {
            if (isOpen) setShown(prompt);
        },
        (error: unknown) => {
            if (isOpen) setFailure(textOf(error));
        },
    );
    const facts = (prompt: PromptShown) => [
        { label: text`Tokens`, value: text`${prompt.total} of ${prompt.most}` },
        ...(prompt.preset === null ? [] : [{ label: text`Preset`, value: text`${prompt.preset}` }]),
        ...prompt.parts.map(({ part, tokens }) => ({
            label: PARTS[part] ?? text`${part as Data}`,
            value: text`${tokens}`,
        })),
    ];
    return (
        <Dialog
            title={props.title}
            onClose={props.onClose}
            actions={
                <Show when={shown()}>
                    {(prompt) => (
                        <Button label={text`Copy`} icon="copy" onPress={() => props.page.ports.copy(prompt().text)} />
                    )}
                </Show>
            }
        >
            <Show when={failure()}>{(why) => <Status tone="error" text={why()} />}</Show>
            <Show when={shown() === null && failure() === null}>
                <Note text={text`Loading…`} />
            </Show>
            <Show when={shown()}>
                {(prompt) => (
                    <Stack>
                        <Show when={prompt().leftOut.length > 0}>
                            <Section title={text`Left out`}>
                                <Status
                                    tone="warning"
                                    text={text`Not sent, because the context template has no place for it.`}
                                />
                                <Facts
                                    facts={prompt().leftOut.map(({ part, count }) => ({
                                        label: PARTS[part] ?? text`${part as Data}`,
                                        value: text`${count}`,
                                    }))}
                                />
                            </Section>
                        </Show>
                        <Section title={text`What it is made of`}>
                            <Facts facts={facts(prompt())} />
                        </Section>
                        <Section title={text`As it is sent`}>
                            <TextEditor
                                label={text`Prompt`}
                                value={prompt().text}
                                syntax="prompt"
                                disabled
                                onChange={() => {}}
                            />
                        </Section>
                    </Stack>
                )}
            </Show>
        </Dialog>
    );
}
