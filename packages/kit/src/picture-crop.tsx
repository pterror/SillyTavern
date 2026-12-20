import { createUniqueId } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { text } from '@st/protocol/text';
import type { PictureCrop as Crop } from '@st/protocol/name-styles';
import { drafted } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { TextView } from './text.tsx';
import type { PictureCropProps } from './api.ts';

// What an arrow key moves the frame by, as a fraction of the picture; with Shift, `BIG_STEP`.
const STEP = 0.01;
const BIG_STEP = 0.1;
const MOVES: Record<string, readonly [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
};

const clamp = (at: number, size: number) => Math.min(Math.max(at, 0), 1 - size);
const sameCrop = (a: Crop, b: Crop) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const percent = (fraction: number) => Math.round(fraction * 100);

/**
 * The part of a picture shown: a frame over `image`, moved by dragging it or by the arrow keys while it has focus
 * (Shift for larger steps). `value`'s fields are fractions of the picture's width and height; the frame keeps its
 * size. A drag sends where it is let go; each key sends where it moved the frame.
 */
export function PictureCrop(props: PictureCropProps): JSX.Element {
    const control = useControl(props);
    const draft = drafted(control, () => props.value, sameCrop);
    const help = createUniqueId();
    let area: HTMLElement | undefined;
    const moveTo = (x: number, y: number): Crop => {
        const now = draft.value();
        return { ...now, x: clamp(x, now.width), y: clamp(y, now.height) };
    };
    const drag = (event: PointerEvent) => {
        const box = area?.getBoundingClientRect();
        if (!box || box.width === 0 || box.height === 0 || props.disabled === true) return;
        event.preventDefault();
        const frame = event.currentTarget as HTMLElement;
        frame.focus();
        frame.setPointerCapture(event.pointerId);
        const start = draft.value();
        const from = { x: event.clientX, y: event.clientY };
        let moved: Crop | null = null;
        const move = (at: PointerEvent) => {
            moved = moveTo(start.x + (at.clientX - from.x) / box.width, start.y + (at.clientY - from.y) / box.height);
            draft.set(moved);
        };
        const up = () => {
            frame.removeEventListener('pointermove', move);
            frame.removeEventListener('pointerup', up);
            frame.removeEventListener('pointercancel', up);
            if (moved !== null) draft.send(moved, props.onChange);
        };
        frame.addEventListener('pointermove', move);
        frame.addEventListener('pointerup', up);
        frame.addEventListener('pointercancel', up);
    };
    const key = (event: KeyboardEvent) => {
        const move = MOVES[event.key];
        if (move === undefined || props.disabled === true) return;
        event.preventDefault();
        const step = event.shiftKey ? BIG_STEP : STEP;
        const now = draft.value();
        draft.send(moveTo(now.x + move[0] * step, now.y + move[1] * step), props.onChange);
    };
    const named = () => {
        const outside = control.outside();
        return outside['label'] === undefined
            ? { 'aria-label': control.name() }
            : { 'aria-labelledby': outside['label'] };
    };
    return (
        <Standalone state={control} kit="picture-crop">
            <span
                data-part="picture"
                ref={(element: HTMLElement) => (area = element)}
                style={{ 'background-image': `url(${JSON.stringify(props.image)})` }}
            >
                <span
                    data-part="frame"
                    role="group"
                    aria-roledescription="crop"
                    tabindex={props.disabled === true ? -1 : 0}
                    aria-disabled={props.disabled === true ? 'true' : undefined}
                    aria-describedby={[help, control.outside()['description']].filter(Boolean).join(' ')}
                    {...named()}
                    style={{
                        left: `${draft.value().x * 100}%`,
                        top: `${draft.value().y * 100}%`,
                        width: `${draft.value().width * 100}%`,
                        height: `${draft.value().height * 100}%`,
                    }}
                    onPointerDown={drag}
                    onKeyDown={key}
                />
            </span>
            <span data-part="help" id={help} aria-live="polite">
                <TextView
                    text={text`From the left ${percent(draft.value().x)}%, from the top ${percent(draft.value().y)}%. Drag or use the arrow keys to move it.`}
                />
            </span>
        </Standalone>
    );
}
