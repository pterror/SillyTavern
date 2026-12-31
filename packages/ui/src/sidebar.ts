import { createSignal } from 'solid-js';

const KEY = 'sidebar/collapsed';

/** Whether the sidebar shows only its icons, per browser. `root` has the class that makes room for it (style.css). */
export function sidebarCollapse(storage: Storage | null, root: HTMLElement) {
    const kept = storage?.getItem(KEY) === 'true';
    const [collapsed, setCollapsed] = createSignal(kept);
    root.classList.toggle('sidebar-collapsed', kept);
    return {
        collapsed,
        set(to: boolean) {
            setCollapsed(to);
            root.classList.toggle('sidebar-collapsed', to);
            storage?.setItem(KEY, String(to));
        },
    };
}

/** Whether the window is too narrow for a sidebar; its pages are then a bar at the bottom (tabs.css). */
export function narrowWindow(): () => boolean {
    const media = window.matchMedia('screen and (max-width: 1000px)');
    const [narrow, setNarrow] = createSignal(media.matches);
    media.addEventListener('change', () => setNarrow(media.matches));
    return narrow;
}
