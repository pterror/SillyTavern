import { Show, createSignal, onCleanup } from 'solid-js';
import { elementSetup } from './element.ts';
import { DialogSurface } from './layers/dialog.tsx';
import { useUi } from './context.ts';
import type { TextBoxPorts, createTextBox } from './text-box.tsx';

export function ExpandedText(props: {
    state: ReturnType<typeof createTextBox>;
    old: Pick<TextBoxPorts, 'editor' | 'changed'>;
    close: () => void;
    preview?: ((text: string) => Promise<string>) | undefined;
}) {
    const { t } = useUi();
    const [preview, setPreview] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    let alive = true;
    onCleanup(() => {
        alive = false;
    });
    const showPreview = async () => {
        if (!props.preview || busy()) return;
        setBusy(true);
        try {
            const text = await props.preview(props.state.read());
            if (alive) {
                setPreview(text);
                setError('');
            }
        } catch {
            if (alive) setError(t('The preview could not be loaded.'));
        } finally {
            if (alive) setBusy(false);
        }
    };
    return (
        <div class="height100p wide100p flex-container flexFlowColumn">
            <Show when={props.preview}>
                <button
                    type="button"
                    class="expanded_macro_preview fa-solid fa-wand-magic-sparkles right_menu_button"
                    title={t('Preview with macros substituted')}
                    aria-label={t('Preview with macros substituted')}
                    aria-busy={busy() ? 'true' : 'false'}
                    onClick={() => {
                        void showPreview();
                    }}
                />
            </Show>
            <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
            <div
                class="expanded_editor"
                ref={elementSetup<HTMLDivElement>((host) => {
                    const editor = props.old.editor(
                        host,
                        props.state.read(),
                        0,
                        (text) => {
                            props.state.show(text);
                            props.old.changed(text);
                        },
                        props.close,
                    );
                    const unbind = props.state.bind((text) => editor.update(text));
                    return () => {
                        unbind();
                        editor.stop();
                    };
                })}
            />
            <Show when={preview() !== null}>
                <DialogSurface
                    title={t('Preview with macros substituted')}
                    wide
                    large
                    okLabel={t('Close')}
                    onAnswer={() => setPreview(null)}
                >
                    <pre class="justifyLeft" style={{ 'white-space': 'pre-wrap', 'word-break': 'break-word' }}>
                        {preview()}
                    </pre>
                </DialogSurface>
            </Show>
        </div>
    );
}
