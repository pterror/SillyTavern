/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, Note, Select, ShapedCrop, Show, Stack, Status, TextField } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Crop } from '../protocol.ts';

// Of the width of a character's picture to its height, wherever only a part of it is shown.
const PICTURE_RATIO = 2 / 3;

/** Asks what to show of a picture. `answer`: the part, `crop` null for the whole one; null: it stays as it is. */
export function CropQuestion(props: {
    image: string;
    crop: Crop | null;
    answer: (chosen: { crop: Crop | null } | null) => void;
}): View {
    const [crop, setCrop] = createSignal(props.crop);
    const close = () => {
        props.answer(null);
    };
    return (
        <Dialog
            title={text`Adjust the crop of the avatar image`}
            onClose={close}
            actions={
                <>
                    <Button label={text`OK`} tone="primary" onPress={() => props.answer({ crop: crop() })} />
                    <Show when={props.crop !== null}>
                        <Button label={text`No crop`} onPress={() => props.answer({ crop: null })} />
                    </Show>
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <ShapedCrop
                label={text`Shown part`}
                image={props.image}
                ratio={PICTURE_RATIO}
                value={crop()}
                onChange={(next) => void setCrop(next)}
            />
        </Dialog>
    );
}

/** Asks whether to go on. `act` runs in the press itself, which some of what a browser does needs. */
export function Confirmation(props: {
    title: Text;
    what: Text;
    label: Text;
    danger?: boolean;
    act?: () => void;
    answer: (goOn: boolean) => void;
}): View {
    const close = () => {
        props.answer(false);
    };
    return (
        <Dialog
            title={props.title}
            onClose={close}
            actions={
                <>
                    <Button
                        label={props.label}
                        tone={props.danger === true ? 'danger' : 'primary'}
                        onPress={() => {
                            props.act?.();
                            props.answer(true);
                        }}
                    />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Note text={props.what} />
        </Dialog>
    );
}

const IN_NOTES = 'notes';
const IN_APP = 'app';

/** Asks where the styles in a character's notes apply. `answer`: whether in the whole app; null: as before. */
export function StylesQuestion(props: { allowed: boolean; answer: (allowed: boolean | null) => void }): View {
    const [allowed, setAllowed] = createSignal(props.allowed);
    const close = () => {
        props.answer(null);
    };
    return (
        <Dialog
            title={text`Allow global styles`}
            onClose={close}
            actions={
                <>
                    <Button label={text`Save`} tone="primary" onPress={() => props.answer(allowed())} />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Stack>
                <Field
                    label={text`Choose how to apply CSS style tags if they are defined in Creator's Notes of this character:`}
                >
                    <Select
                        value={allowed() ? IN_APP : IN_NOTES}
                        options={[
                            { value: IN_NOTES, label: text`Just to Creator's Notes` },
                            { value: IN_APP, label: text`Apply to the entire app` },
                        ]}
                        onChange={(where) => void setAllowed(where === IN_APP)}
                    />
                </Field>
                <Status tone="warning" text={text`CAUTION: Malformed styles may cause issues.`} />
            </Stack>
        </Dialog>
    );
}

/** What a card is replaced with: what is at a URL, or a file yet to be chosen. */
export type Replacement = { url: string } | 'file';

/** Asks what to replace a card with. `source`: where it was downloaded from. */
export function ReplaceQuestion(props: {
    source: string | null;
    answer: (replacement: Replacement | null) => void;
}): View {
    const [url, setUrl] = createSignal(props.source ?? '');
    const close = () => {
        props.answer(null);
    };
    const download = () => {
        const typed = url().trim();
        if (typed === '') throw text`Enter a URL.`;
        props.answer({ url: typed });
    };
    return (
        <Dialog
            title={text`Replace Character`}
            onClose={close}
            actions={
                <>
                    <Button label={text`Replace with URL`} onPress={download} />
                    <Button label={text`Replace with File`} onPress={() => props.answer('file')} />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Stack>
                <Note text={text`Choose a new character card to replace this character with.`} />
                <Show when={props.source}>
                    {(source) => <Note text={text`This character was downloaded from: ${source() as Data}`} />}
                </Show>
                <Note
                    text={text`Everything that happened with this character is kept, but changes made here to its card are lost.`}
                />
                <TextField
                    label={text`URL of the character card`}
                    value={url()}
                    onChange={(typed) => void setUrl(typed)}
                    onConfirm={() => {
                        if (url().trim() !== '') download();
                    }}
                />
            </Stack>
        </Dialog>
    );
}
