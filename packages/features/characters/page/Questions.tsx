/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, For, Note, Stack, TextEditor } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';

const SOURCES: readonly { label: Text; examples: readonly string[] }[] = [
    { label: text`Chub Character (Direct Link or ID)`, examples: ['Anonymous/example-character'] },
    { label: text`Chub Lorebook (Direct Link or ID)`, examples: ['lorebooks/bartleby/example-lorebook'] },
    {
        label: text`JanitorAI Character (Direct Link or UUID)`,
        examples: ['ddd1498a-a370-4136-b138-a8cd9461fdfe_character-aqua-the-useless-goddess'],
    },
    {
        label: text`Pygmalion.chat Character (Direct Link or UUID)`,
        examples: ['a7ca95a1-0c88-4e23-91b3-149db1e78ab9'],
    },
    { label: text`AICharacterCards.com Character (Direct Link or ID)`, examples: ['AICC/aicharcards/the-game-master'] },
    {
        label: text`Direct PNG Link (refer to \`config.yaml\` for allowed hosts)`,
        examples: ['https://files.catbox.moe/notarealfile.png'],
    },
    {
        label: text`RisuRealm Character (Direct Link)`,
        examples: ['https://realm.risuai.net/character/3ca54c71-6efe-46a2-b9d0-4f62df23d712'],
    },
    {
        label: text`Perchance Character (Direct Link or UUID + .gz)`,
        examples: [
            'https://perchance.org/ai-character-chat?data=Loreena~cb3a1b531477378db7cad0148ba62d71.gz',
            'Loreena~cb3a1b531477378db7cad0148ba62d71.gz',
        ],
    },
];

const linesOf = (typed: string) =>
    typed
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '');

/** Asks what to import from the web. `answer` is given the URLs or ids; null: nothing. */
export function ImportUrls(props: { answer: (sources: string[] | null) => void }): View {
    const [typed, setTyped] = createSignal('');
    const close = () => {
        props.answer(null);
    };
    return (
        <Dialog
            title={text`Import Characters`}
            onClose={close}
            actions={
                <>
                    <Button label={text`Import`} onPress={() => props.answer(linesOf(typed()))} />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Stack>
                <TextEditor
                    label={text`Enter the URL of the content to import`}
                    value={typed()}
                    onChange={(value) => void setTyped(value)}
                />
                <Note text={text`Write each URL or ID into a new line.`} />
                <Note text={text`Supported sources:`} />
                <For each={SOURCES}>
                    {({ label, examples }) => <Note text={text`${label}\nExample: ${examples.join('\n') as Data}`} />}
                </For>
            </Stack>
        </Dialog>
    );
}

/**
 * Asks how characters go in Personas whose descriptions name {{char}} or {{user}}, as that of `name`. `only`: there is
 * no other. The answer is whether they go in as copies with the two swapped; null: none goes in.
 */
export function SwapQuestion(props: { name: string; only?: boolean; answer: (swap: boolean | null) => void }): View {
    const close = () => {
        props.answer(null);
    };
    const name = () => props.name as Data;
    return (
        <Dialog
            title={props.only === true ? text`Put ${name()} in Personas` : text`Put in Personas`}
            onClose={close}
            actions={
                <>
                    <Button
                        label={
                            props.only === true
                                ? text`Put in a copy with the two swapped`
                                : text`Put in copies with the two swapped`
                        }
                        onPress={() => props.answer(true)}
                    />
                    <Button
                        label={props.only === true ? text`Put it in as it is` : text`Put them in as they are`}
                        onPress={() => props.answer(false)}
                    />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Note
                text={
                    props.only === true
                        ? text`The description says {{char}} or {{user}}. When you play ${name()}, {{user}} is ${name()} and {{char}} is whom you talk to.`
                        : text`Some descriptions, as that of ${name()}, say {{char}} or {{user}}. When you play ${name()}, {{user}} is ${name()} and {{char}} is whom you talk to.`
                }
            />
        </Dialog>
    );
}
