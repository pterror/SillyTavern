/** @jsxImportSource @st/kit */
import { Button, Dialog, For, Note } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';

/** Asks before the `count` tags no character has are deleted. What `prune` rejects with is said at the button. */
export function PruneTags(props: { count: number; prune: () => Promise<unknown>; close: () => void }): View {
    const close = () => {
        props.close();
    };
    return (
        <Dialog
            title={text`Remove unused tags`}
            onClose={close}
            actions={
                <>
                    <Button
                        label={text`Remove ${props.count} tags`}
                        tone="danger"
                        onPress={async () => {
                            await props.prune();
                            close();
                        }}
                    />
                    <Button label={text`Cancel`} onPress={close} />
                </>
            }
        >
            <Note text={text`${props.count} tags are on no character.`} />
        </Dialog>
    );
}

/** Asks what a backup does to the tags it shares with those there are. */
export function RestoreTags(props: { restore: (overwrite: boolean) => Promise<unknown>; close: () => void }): View {
    const answer = (label: Text, overwrite: boolean) => (
        <Button
            label={label}
            onPress={async () => {
                await props.restore(overwrite);
                props.close();
            }}
        />
    );
    return (
        <Dialog
            title={text`Restore tags`}
            onClose={() => {
                props.close();
            }}
            actions={
                <>
                    {answer(text`Overwrite`, true)}
                    {answer(text`Keep existing`, false)}
                </>
            }
        >
            <Note
                text={text`Where the backup has a tag you have too, should its name, folder and other settings replace yours?`}
            />
        </Dialog>
    );
}

/** What of a backup wasn't restored. */
export function RestoreReport(props: { lines: readonly string[]; close: () => void }): View {
    const close = () => {
        props.close();
    };
    return (
        <Dialog
            title={text`Tag restore warnings`}
            onClose={close}
            actions={<Button label={text`OK`} onPress={close} />}
        >
            <For each={props.lines}>{(line) => <Note text={text`${line as Data}`} />}</For>
        </Dialog>
    );
}
