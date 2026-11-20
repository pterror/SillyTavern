import { createSignal } from 'solid-js';
import { ask } from '@st/page/dialog';
import { elementSetup } from '@st/page/element';

export type CropRect = { x: number; y: number; width: number; height: number };
export type CropWidget = (image: HTMLImageElement, change: (rect: CropRect) => void) => () => void;

export async function cropGroupAvatar(source: string, bind: CropWidget, t: (text: string) => string) {
    const [rect, setRect] = createSignal<CropRect | null>(null);
    const answer = await ask(
        {
            kind: 'confirm',
            message: t('Set the crop position of the avatar image'),
            canConfirm: () => rect() !== null,
            body: () => (
                <div class="popup-crop-wrap" style={{ display: 'block' }}>
                    <img
                        class="popup-crop-image"
                        src={source}
                        alt={t('Group avatar crop preview')}
                        ref={elementSetup((image) =>
                            bind(image, (value) =>
                                setRect(
                                    value.width > 0 &&
                                        value.height > 0 &&
                                        [value.x, value.y, value.width, value.height].every(Number.isFinite)
                                        ? value
                                        : null,
                                ),
                            ),
                        )}
                    />
                </div>
            ),
        },
        t,
    );
    return answer === null ? null : rect();
}
