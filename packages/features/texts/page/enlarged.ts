import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

const MAX_SCALE = 5;
const STEP = 0.25;

/**
 * Shows an image over the whole page: a press on it switches between its own size and fitting the window, the wheel and
 * the buttons scale it; Escape or a press beside it closes. `title`: said below it; '' for none.
 */
export function showEnlarged(address: string, title: string, t: (text: Text) => string): void {
    const dialog = document.createElement('dialog');
    dialog.className = 'enlarged';
    dialog.ariaLabel = title === '' ? t(text`Image`) : title;
    const image = document.createElement('img');
    image.src = address;
    image.alt = title;
    const frame = document.createElement('div');
    frame.className = 'enlarged-frame';
    frame.append(image);

    let scale = 1;
    const scaleTo = (next: number) => {
        scale = Math.min(MAX_SCALE, Math.max(1, next));
        image.style.transform = scale === 1 ? '' : `scale(${scale})`;
    };
    const button = (icon: string, label: Text, act: () => void) => {
        const made = document.createElement('button');
        made.type = 'button';
        made.className = `right_menu_button fa-solid ${icon}`;
        made.title = t(label);
        made.ariaLabel = made.title;
        made.addEventListener('click', act);
        return made;
    };
    const controls = document.createElement('div');
    controls.className = 'enlarged-controls';
    controls.append(
        button('fa-magnifying-glass-plus', text`Zoom in`, () => scaleTo(scale + STEP)),
        button('fa-magnifying-glass-minus', text`Zoom out`, () => scaleTo(scale - STEP)),
        button('fa-magnifying-glass', text`Reset zoom`, () => scaleTo(1)),
        button('fa-xmark', text`Close`, () => {
            dialog.close();
        }),
    );
    dialog.append(frame, controls);
    if (title.trim() !== '') {
        const said = document.createElement('p');
        said.textContent = title;
        dialog.append(said);
    }

    image.addEventListener('click', () => void dialog.classList.toggle('enlarged-whole'));
    frame.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            scaleTo(scale + (event.deltaY < 0 ? STEP : -STEP));
        },
        { passive: false },
    );
    dialog.addEventListener('click', ({ target }) => {
        if (target === dialog || target === frame) dialog.close();
    });
    dialog.addEventListener('close', () => {
        dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
}
