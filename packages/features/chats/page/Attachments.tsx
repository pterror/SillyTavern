/** @jsxImportSource @st/kit */
import { Button, For, Link, Media, Row, Show } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import { canOpen, isOurs, shownOf } from './attachments.ts';
import type { Attached } from './attachments.ts';

/** What is attached to a message or to what is being written. `quiet`: as for a `Row`, for the ways to take it off. */
export function Attachments(props: {
    attached: readonly Attached[];
    onRemove?: ((attached: Attached) => PromiseLike<unknown> | void) | undefined;
    quiet?: boolean;
    small?: boolean;
}): View {
    return (
        <For each={props.attached}>
            {(each) => {
                const { kind, url, name } = shownOf(each);
                return (
                    <Row>
                        <Show
                            when={kind !== 'file' && isOurs(url) && kind}
                            fallback={
                                <Show when={canOpen(url)} fallback={text`${name}`}>
                                    <Link label={text`${name}`} url={url} />
                                </Show>
                            }
                        >
                            {(media) => <Media kind={media()} url={url} label={text`${name}`} small={props.small} />}
                        </Show>
                        <Show when={props.onRemove}>
                            {(remove) => (
                                <Row quiet={props.quiet === true}>
                                    <Button
                                        label={text`Take off ${name}`}
                                        icon="close"
                                        iconOnly
                                        onPress={() => remove()(each)}
                                    />
                                </Row>
                            )}
                        </Show>
                    </Row>
                );
            }}
        </For>
    );
}
