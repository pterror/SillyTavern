import { Show, createSignal } from 'solid-js';
import { elementSetup } from './element.ts';
import { MacroPreview } from './macro-preview.tsx';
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
    return (
        <div class="height100p wide100p flex-container flexFlowColumn">
            <Show when={props.preview}>
                <button
                    type="button"
                    class="expanded_macro_preview fa-solid fa-wand-magic-sparkles right_menu_button"
                    title={t('Preview with macros substituted')}
                    aria-label={t('Preview with macros substituted')}
                    onClick={() => {
                        setPreview(props.state.read());
                    }}
                />
            </Show>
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
                <MacroPreview
                    text={preview() ?? ''}
                    load={(text) => props.preview!(text)}
                    close={() => setPreview(null)}
                />
            </Show>
        </div>
    );
}
