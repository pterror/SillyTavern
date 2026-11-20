import { onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useUi } from './context.ts';

/** The caller owns the layer's host; this surface owns its controls and focus registration. */
export function EditorLayer(props: {
    host: HTMLElement;
    title: string;
    close: () => void;
    attach: (host: HTMLElement) => void;
    children: JSX.Element;
}) {
    const { focusActions } = useUi();
    onSettled(() => {
        props.attach(props.host);
        return focusActions.attach(props.host, { cancel: props.close });
    });
    return (
        <>
            <div class="editorLayerBar">
                <button
                    type="button"
                    class="editorLayerClose menu_button fa-solid fa-minimize"
                    title={props.title}
                    aria-label={props.title}
                    onClick={props.close}
                />
            </div>
            <div class="editorLayerBody">{props.children}</div>
        </>
    );
}
