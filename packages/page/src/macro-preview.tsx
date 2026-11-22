import { Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { DialogSurface } from './layers/dialog.tsx';
import { useUi } from './context.ts';

export function MacroPreview(props: { text: string; load: (text: string) => Promise<string>; close: () => void }) {
    const { t } = useUi();
    const [text, setText] = createSignal<string | null>(null);
    const [error, setError] = createSignal(false);
    const [busy, setBusy] = createSignal(true);
    let alive = true,
        round = 0;
    onCleanup(() => {
        alive = false;
        round++;
    });
    const load = async () => {
        const request = ++round;
        setBusy(true);
        setError(false);
        try {
            const previewText = await props.load(props.text);
            if (alive && request === round) setText(previewText);
        } catch {
            if (alive && request === round) setError(true);
        } finally {
            if (alive && request === round) setBusy(false);
        }
    };
    onSettled(() => {
        void load();
    });
    return (
        <DialogSurface
            title={t('Preview with macros substituted')}
            wide
            large
            scroll
            okLabel={t('Close')}
            onAnswer={props.close}
        >
            <Show when={busy()}>
                <p role="status">{t('Loading...')}</p>
            </Show>
            <Show when={error()}>
                <p role="alert">{t('The preview could not be loaded.')}</p>
                <button
                    type="button"
                    class="menu_button"
                    onClick={() => {
                        void load();
                    }}
                >
                    {t('Retry')}
                </button>
            </Show>
            <Show when={text() !== null}>
                <pre class="justifyLeft" style={{ 'white-space': 'pre-wrap', 'word-break': 'break-word' }}>
                    {text()}
                </pre>
            </Show>
        </DialogSurface>
    );
}
