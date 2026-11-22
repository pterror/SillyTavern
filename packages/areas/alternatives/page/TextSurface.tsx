import { For, Show, createSignal, flush, onCleanup, untrack } from 'solid-js';
import { useUi } from '@st/page/context';
import type { Item } from '../protocol.ts';
import type { OldPage } from './Alternatives.tsx';

export function createTextSurface() {
    type Paint = { text: string; spans: readonly number[] | null; stamp: string };
    const [value, setValue] = createSignal<Paint | null>(null);
    let receive: ((paint: Paint) => void) | null = null;
    return {
        value,
        show(text: string, spans: readonly number[] | null) {
            const next = {
                text,
                spans: spans === null ? null : [...spans],
                stamp: `${text}\u0000${spans?.join(',') ?? ''}`,
            };
            flush(() => setValue(next));
            receive?.(next);
        },
        key: () => value()?.stamp ?? '',
        bind(draw: (paint: Paint) => void) {
            receive = draw;
            const current = untrack(value);
            if (current !== null) draw(current);
            return () => {
                if (receive === draw) receive = null;
            };
        },
    };
}

/** Solid owns the surface; the shared reader owns only the contents of its provided host. */
export function TextSurface(props: {
    state: ReturnType<typeof createTextSurface>;
    item: Item;
    old: Pick<OldPage, 'reader'>;
    mesId: number | null;
    card: string | null;
}) {
    const { t } = useUi();
    const [error, setError] = createSignal('');
    let alive = true;
    onCleanup(() => {
        alive = false;
    });
    return (
        <>
            <Show when={props.state.value()} fallback={props.item.text}>
                <For
                    each={[
                        JSON.stringify([props.item.name, props.item.role, props.item.macros, props.item.authorship]),
                    ]}
                >
                    {() => {
                        const host = (<div />) as HTMLDivElement;
                        const reader = untrack(() => props.old.reader(host, props.item, props.mesId, props.card));
                        let painted = '';
                        let failed = false;
                        const unbind = props.state.bind((value) => {
                            if (painted === value.stamp) return;
                            try {
                                reader.show(value.text, value.spans);
                                painted = value.stamp;
                                if (failed)
                                    queueMicrotask(() => {
                                        if (alive) setError('');
                                    });
                                failed = false;
                            } catch {
                                failed = true;
                                queueMicrotask(() => {
                                    if (alive) setError(t('This swipe could not be drawn.'));
                                });
                            }
                        });
                        onCleanup(() => {
                            unbind();
                            reader.stop();
                        });
                        return host;
                    }}
                </For>
            </Show>
            <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
        </>
    );
}
