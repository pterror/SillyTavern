import { afterEach, expect, test } from 'vite-plus/test';
import { parkTabDialogs } from '../src/layers/tab-dialogs.ts';

const stops: (() => void)[] = [];
afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// A page tab's body, `old`'s dialogs drawn outside it, and the parking between them, with `old` in sight.
function page() {
    const parking = parkTabDialogs(
        document,
        (element) => element.closest<HTMLElement>('[data-tab]')?.dataset['tab'] ?? null,
        'old',
    );
    stops.push(() => parking.stop());
    const body = document.createElement('div');
    body.dataset['tab'] = 'page';
    document.body.append(body);
    parking.inSight(new Set(['old']));
    return { parking, body };
}

// Shows a dialog modal in `parent`, firing the `toggle` happy-dom doesn't; the `close` events its owner hears.
async function modal(parent: HTMLElement) {
    const dialog = document.createElement('dialog');
    parent.append(dialog);
    const answers: Event[] = [];
    dialog.addEventListener('close', (event) => answers.push(event));
    const toggles: Event[] = [];
    dialog.addEventListener('toggle', (event) => toggles.push(event), { once: true });
    dialog.showModal();
    await flush();
    if (toggles.length === 0)
        dialog.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'open', oldState: 'closed' }));
    return { dialog, answers };
}

const input = () => window.dispatchEvent(new Event('pointerdown'));

test("hides a dialog while its tab isn't shown, unanswered, and shows it again with the tab", async () => {
    const { parking } = page();
    const { dialog, answers } = await modal(document.body);
    input();
    parking.inSight(new Set(['page']));
    await flush();
    expect(dialog.open).toBe(false);
    expect(dialog.style.display).toBe('none');
    expect(answers).toHaveLength(0);
    parking.inSight(new Set(['old']));
    expect(dialog.open).toBe(true);
    expect(dialog.style.display).toBe('');
    expect(dialog.matches(':modal')).toBe(true);
    dialog.close();
    await flush();
    expect(answers).toHaveLength(1);
});

test("keeps a page tab's dialog drawn in its body with that tab", async () => {
    const { parking, body } = page();
    parking.inSight(new Set(['page']));
    const { dialog } = await modal(body);
    input();
    parking.inSight(new Set(['page', 'old']));
    expect(dialog.open).toBe(true);
    parking.inSight(new Set(['old']));
    expect(dialog.open).toBe(false);
});

test('leaves a dialog opened since the last input, which may be the one switching tabs', async () => {
    const { parking } = page();
    input();
    const { dialog } = await modal(document.body);
    parking.inSight(new Set(['page']));
    expect(dialog.open).toBe(true);
});

test("leaves a dialog opened while its tab wasn't shown", async () => {
    const { parking } = page();
    parking.inSight(new Set(['page']));
    const { dialog } = await modal(document.body);
    input();
    parking.inSight(new Set(['other']));
    expect(dialog.open).toBe(true);
});
