/** @jsxImportSource @st/kit */
import { Button, Dialog, For, Note } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';

/**
 * `prune`: whether to remove the `count` unused tags. `restore`: whether a backup overwrites the tags it shares with
 * the stored ones. `restoreReport`: what a restore warned about, line by line (names and errors from the backup).
 */
export type MaintenanceView =
    | { kind: 'prune'; count: number }
    | { kind: 'restore' }
    | { kind: 'restoreReport'; lines: Data[] };

/** Asks about, or reports on, a prune or a restore; `answer(true)` is its first action (Remove, Overwrite, OK). */
export function Maintenance(props: { view: MaintenanceView; answer: (confirmed: boolean) => void }): View {
    switch (props.view.kind) {
        case 'prune':
            return (
                <Dialog
                    title={text`Remove unused tags`}
                    onClose={() => props.answer(false)}
                    actions={
                        <>
                            <Button
                                label={text`Remove ${props.view.count} tags`}
                                tone="danger"
                                onPress={() => {
                                    props.answer(true);
                                }}
                            />
                            <Button
                                label={text`Cancel`}
                                onPress={() => {
                                    props.answer(false);
                                }}
                            />
                        </>
                    }
                >
                    <Note text={text`${props.view.count} tags are on no character or group.`} />
                </Dialog>
            );
        case 'restore':
            return (
                <Dialog
                    title={text`Restore tags`}
                    onClose={() => props.answer(false)}
                    actions={
                        <>
                            <Button
                                label={text`Overwrite`}
                                onPress={() => {
                                    props.answer(true);
                                }}
                            />
                            <Button
                                label={text`Keep existing`}
                                onPress={() => {
                                    props.answer(false);
                                }}
                            />
                        </>
                    }
                >
                    <Note
                        text={text`You have tags already. Where the backup has one of them, should its name, folder and other settings replace yours?`}
                    />
                </Dialog>
            );
        case 'restoreReport':
            return (
                <Dialog
                    title={text`Tag restore warnings`}
                    onClose={() => props.answer(false)}
                    actions={
                        <Button
                            label={text`OK`}
                            onPress={() => {
                                props.answer(true);
                            }}
                        />
                    }
                >
                    <For each={props.view.lines}>{(line) => <Note text={text`${line}`} />}</For>
                </Dialog>
            );
    }
}
