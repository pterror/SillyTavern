import type { Where } from './api.ts';

/**
 * Where a press asks to open: a new tab with Ctrl, Cmd or Shift held (unless `modified` is false) or the middle button.
 */
export function whereOf(event: MouseEvent | KeyboardEvent, modified = true): Where {
    const held = modified && (event.ctrlKey || event.metaKey || event.shiftKey);
    return held || ('button' in event && event.button === 1) ? 'newTab' : 'here';
}

/**
 * Reports the presses on `element` that open a thing, each with where to open it, for a widget whose own press comes
 * without its event: the widget's press handler calls `pressed(thing)`, which opens where the input that made it says.
 * A middle click opens in a new tab, and so does a click or Enter with Ctrl, Cmd or Shift that the widget's bindings
 * don't take as a press (they match modifiers exactly); `at` names the thing such an input is on, or undefined for none.
 * `modified`: false where those keys mean something else (picking, in a grid with selection), so they don't open.
 */
export function openPresses<T>(
    element: HTMLElement,
    at: (target: EventTarget | null) => T | undefined,
    open: (thing: T, where: Where) => void,
    modified: () => boolean = () => true,
): { pressed: (thing: T) => void } {
    let held = false;
    // Whether the input under way has opened already: the widget took it as a press, or a modified click or Enter
    // did (Enter on a button is followed by a click of its own).
    let taken = false;
    const start = (event: MouseEvent | KeyboardEvent) => {
        held = whereOf(event, modified()) === 'newTab';
        taken = false;
    };
    const unpressed = (event: MouseEvent | KeyboardEvent) => {
        const thing = at(event.target);
        if (taken || thing === undefined) return;
        taken = true;
        event.preventDefault();
        open(thing, 'newTab');
    };
    element.addEventListener('pointerdown', start, true);
    element.addEventListener('keydown', start, true);
    element.addEventListener('click', (event) => {
        if (whereOf(event, modified()) === 'newTab') unpressed(event);
    });
    element.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && whereOf(event, modified()) === 'newTab') unpressed(event);
    });
    element.addEventListener('auxclick', (event) => {
        if (event.button === 1) unpressed(event);
    });
    return {
        pressed: (thing) => {
            taken = true;
            open(thing, held ? 'newTab' : 'here');
        },
    };
}
