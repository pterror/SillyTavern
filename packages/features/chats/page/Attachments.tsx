/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, For, Link, Media, Row, Show } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { canOpen, isOurs, shownOf, siteOf } from './attachments.ts';
import type { Attached } from './attachments.ts';

/** What is attached to a message or to what is being written. `quiet`: as for a `Row`, for the ways to take it off. */
export function Attachments(props: {
    attached: readonly Attached[];
    onRemove?: ((attached: Attached) => PromiseLike<unknown> | void) | undefined;
    quiet?: boolean;
    small?: boolean;
    /** Whether what is on other sites loads without being asked for. */
    outside?: boolean;
}): View {
    return (
        <For each={props.attached}>
            {(each) => {
                const { kind, url, name } = shownOf(each);
                const site = siteOf(each);
                const [isAskedFor, setAskedFor] = createSignal(false);
                const loads = () => isOurs(url) || (site !== null && (props.outside === true || isAskedFor()));
                return (
                    <Row>
                        <Show
                            when={kind !== 'file' && loads() && kind}
                            fallback={
                                <>
                                    <Show when={site}>
                                        {(from) => (
                                            <Button
                                                label={text`Show what is at ${from() as Data}`}
                                                icon="image"
                                                onPress={() => void setAskedFor(true)}
                                            />
                                        )}
                                    </Show>
                                    <Show when={canOpen(url)} fallback={text`${name}`}>
                                        <Link label={text`${name}`} url={url} />
                                    </Show>
                                </>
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
