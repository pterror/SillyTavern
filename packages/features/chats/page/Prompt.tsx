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
    main: text`Main Prompt`,
    system_prompt: text`System Prompt`,
    story_string: text`Story String`,
    description: text`Description`,
    personality: text`Personality`,
    scenario: text`Scenario`,
    persona: text`Persona Description`,
    world_info: text`Worlds`,
    examples: text`Example Messages`,
    chat_start: text`Messages Start`,
    chat_history: text`Messages`,
    injections: text`At Depth`,
    post_history: text`Post-History Instructions`,
    auxiliary: text`Auxiliary Prompt`,
    nudge: text`Nudges`,
    impersonate: text`Impersonation Prompt`,
    extensions: text`Extensions`,
    summary: text`Summary`,
    authors_note: text`Author’s Note`,
    bias: text`Start Reply With`,
    other_prompts: text`Other Prompts`,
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
                                    text={text`Disabled in the prompt list.`}
                                />
                                <Facts
                                    facts={prompt().leftOut.map(({ part, count }) => ({
                                        label: PARTS[part] ?? text`${part as Data}`,
                                        value: text`${count}`,
                                    }))}
                                />
                            </Section>
                        </Show>
                        <Section title={text`Itemization`}>
                            <Facts facts={facts(prompt())} />
                        </Section>
                        <Section title={text`Raw Prompt`}>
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
