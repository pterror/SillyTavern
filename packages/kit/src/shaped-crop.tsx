import { Show, createSignal, createUniqueId } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { text } from '@st/protocol/text';
import type { PictureCrop as Crop } from '@st/protocol/name-styles';
import { Standalone, useControl } from './field.tsx';
import { TextView } from './text.tsx';
import type { ShapedCropProps } from './api.ts';

type Size = { width: number; height: number };
type Point = { x: number; y: number };

// Of the picture's size: what a key moves the frame by, or changes its size by. With Shift, `BIG_STEP`.
const STEP = 0.01;
const BIG_STEP = 0.1;
const MOVES: Record<string, readonly [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
};
const SIZES: Record<string, number> = { '+': 1, '=': 1, '-': -1, _: -1 };
// The frame's smallest width, of the largest it can have.
const SMALLEST = 0.05;

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
type Corner = (typeof CORNERS)[number];

const between = (least: number, at: number, most: number) => Math.min(Math.max(at, least), Math.max(least, most));
const whole = ({ x, y, width, height }: Crop, of: Size): Crop => {
    const size = { width: Math.min(Math.round(width), of.width), height: Math.min(Math.round(height), of.height) };
    return {
        ...size,
        x: between(0, Math.round(x), of.width - size.width),
        y: between(0, Math.round(y), of.height - size.height),
    };
};
const largest = (ratio: number, { width, height }: Size) => Math.min(width, height * ratio);

/** The largest part of `ratio` in the middle of a picture of size `of`. */
const middle = (ratio: number, of: Size): Crop => {
    const width = largest(ratio, of);
    const height = width / ratio;
    return { x: (of.width - width) / 2, y: (of.height - height) / 2, width, height };
};

/**
 * The part of a picture to show, of a fixed shape: a frame over the whole picture. It is moved by dragging it or by the
 * arrow keys, and resized by dragging a corner or by + and − (Shift for larger steps).
 */
export function ShapedCrop(props: ShapedCropProps): JSX.Element {
    const control = useControl(props);
    const help = createUniqueId();
    const [size, setSize] = createSignal<Size | null>(null);
    const [isBroken, setBroken] = createSignal(false);
    let area: HTMLElement | undefined;
    const shown = (of: Size): Crop => props.value ?? middle(props.ratio, of);
    const change = (next: Crop, of: Size) => {
        props.onChange(whole(next, of));
    };

    // Of `width`, with the corner across from `corner` where it is, as large as fits.
    const resized = (at: Crop, corner: Corner, width: number, of: Size): Crop => {
        const isLeft = corner.endsWith('left');
        const isTop = corner.startsWith('top');
        const fixed = { x: isLeft ? at.x + at.width : at.x, y: isTop ? at.y + at.height : at.y };
        const room = Math.min(
            isLeft ? fixed.x : of.width - fixed.x,
            (isTop ? fixed.y : of.height - fixed.y) * props.ratio,
        );
        const next = Math.min(Math.max(width, largest(props.ratio, of) * SMALLEST), room);
        const height = next / props.ratio;
        return { x: isLeft ? fixed.x - next : fixed.x, y: isTop ? fixed.y - height : fixed.y, width: next, height };
    };

    // `to`: the crop once the pointer has moved by a distance in the picture's pixels.
    const drag = (event: PointerEvent, of: Size, to: (by: Point) => Crop) => {
        const box = area?.getBoundingClientRect();
        if (!box || box.width === 0 || box.height === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const held = event.currentTarget as HTMLElement;
        held.closest<HTMLElement>('[data-part=frame]')?.focus();
        held.setPointerCapture(event.pointerId);
        const move = (at: PointerEvent) => {
            const x = ((at.clientX - event.clientX) / box.width) * of.width;
            const y = ((at.clientY - event.clientY) / box.height) * of.height;
            change(to({ x, y }), of);
        };
        const up = () => {
            held.removeEventListener('pointermove', move);
            held.removeEventListener('pointerup', up);
            held.removeEventListener('pointercancel', up);
        };
        held.addEventListener('pointermove', move);
        held.addEventListener('pointerup', up);
        held.addEventListener('pointercancel', up);
    };
    const dragFrame = (event: PointerEvent, of: Size) => {
        const at = shown(of);
        drag(event, of, ({ x, y }) => ({ ...at, x: at.x + x, y: at.y + y }));
    };
    const dragCorner = (event: PointerEvent, of: Size, corner: Corner) => {
        const at = shown(of);
        const wider = corner.endsWith('left') ? -1 : 1;
        const taller = corner.startsWith('top') ? -1 : 1;
        drag(event, of, ({ x, y }) =>
            resized(at, corner, at.width + Math.max(x * wider, y * taller * props.ratio), of),
        );
    };
    const key = (event: KeyboardEvent, of: Size) => {
        const at = shown(of);
        const step = event.shiftKey ? BIG_STEP : STEP;
        const move = MOVES[event.key];
        const grow = SIZES[event.key];
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (move !== undefined) {
            event.preventDefault();
            change({ ...at, x: at.x + move[0] * step * of.width, y: at.y + move[1] * step * of.height }, of);
        } else if (grow !== undefined) {
            event.preventDefault();
            // About its middle.
            const most = largest(props.ratio, of);
            const width = between(most * SMALLEST, at.width + grow * step * most, most);
            const height = width / props.ratio;
            change({ x: at.x + (at.width - width) / 2, y: at.y + (at.height - height) / 2, width, height }, of);
        }
    };
    const named = () => {
        const outside = control.outside();
        return outside['label'] === undefined
            ? { 'aria-label': control.name() }
            : { 'aria-labelledby': outside['label'] };
    };
    const percent = (part: number, of: number) => `${(part / of) * 100}%`;
    return (
        <Standalone state={control} kit="shaped-crop">
            <span data-part="picture" ref={(element: HTMLElement) => (area = element)}>
                <img
                    src={props.image}
                    alt=""
                    draggable={false}
                    onLoad={(event) => {
                        const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
                        setSize({ width, height });
                    }}
                    onError={() => setBroken(true)}
                />
                <Show when={size()}>
                    {(of) => (
                        <span
                            data-part="frame"
                            role="group"
                            aria-roledescription="crop"
                            tabindex={0}
                            aria-describedby={help}
                            {...named()}
                            style={{
                                left: percent(shown(of()).x, of().width),
                                top: percent(shown(of()).y, of().height),
                                width: percent(shown(of()).width, of().width),
                                height: percent(shown(of()).height, of().height),
                            }}
                            onPointerDown={(event: PointerEvent) => dragFrame(event, of())}
                            onKeyDown={(event: KeyboardEvent) => key(event, of())}
                        >
                            {CORNERS.map((corner) => (
                                <span
                                    data-part="corner"
                                    data-corner={corner}
                                    onPointerDown={(event: PointerEvent) => dragCorner(event, of(), corner)}
                                />
                            ))}
                        </span>
                    )}
                </Show>
            </span>
            <span data-part="help" id={help} aria-live="polite">
                <Show when={isBroken()}>
                    <TextView text={text`The picture can’t be shown.`} />
                </Show>
                <Show when={size()}>
                    {(of) => (
                        <TextView
                            text={text`${Math.round(shown(of()).width)} by ${Math.round(shown(of()).height)} pixels, from the left ${Math.round(shown(of()).x)}, from the top ${Math.round(shown(of()).y)}. Drag it or use the arrow keys to move it. Drag a corner or use + and − to resize it.`}
                        />
                    )}
                </Show>
            </span>
        </Standalone>
    );
}
