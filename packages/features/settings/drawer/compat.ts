import { createEffect, createMemo, createRoot } from 'solid-js';
import { FIELDS, LIVE_VIEW, VIEW, samplerSelectOf, settingAtPath } from '../protocol.ts';
import type { ConnectionStatus, HeldSettings, LiveView, SamplerSelect, SettingsView } from '../protocol.ts';
import type { Client } from '@st/page/client';

export const SERVER_OWNED = new Set(FIELDS.flatMap((field) => field.path ?? []));

// The drawers' bindings: upstream's scripts address settings by page path; the view and actions by setting name.
export function settingsCompat(client: Client) {
    const view = client.view<SettingsView>(VIEW);
    const live = client.view<LiveView>(LIVE_VIEW);
    const valueAt = (path: string): unknown => {
        const setting = settingAtPath(path);
        return setting === undefined ? undefined : view()?.values[setting];
    };
    // At the top of the tab's range, as the level slider sets it.
    const set = (setting: string, value: unknown) =>
        client.send('settings.set', { setting, level: view()?.range.to ?? 'default', value });
    return {
        bind(object: Record<string, unknown>, prefix: string) {
            for (const field of FIELDS) {
                const path = field.path;
                if (path === undefined || !path.startsWith(`${prefix}.`)) continue;
                const key = path.slice(prefix.length + 1);
                const loaded = object[key];
                let pending: { value: unknown } | null = null;
                const read = () => {
                    if (pending) return pending.value;
                    const settingsView = view();
                    return settingsView ? settingsView.values[field.setting] : loaded;
                };
                Object.defineProperty(object, key, {
                    enumerable: true,
                    configurable: true,
                    get: read,
                    set: (value: unknown) => {
                        if (Object.is(value, read())) return;
                        const write = { value };
                        pending = write;
                        void set(field.setting, value).then((result) => {
                            if (pending === write) pending = null;
                            if (!result.ok) console.warn(`[settings] ${field.setting} not set: ${result.error}`);
                        });
                    },
                });
            }
        },
        samplers: (backend?: string): SamplerSelect => {
            const current = view();
            return current ? samplerSelectOf(current, backend ?? current.api.textgen) : { manual: false, visible: [] };
        },
        setSamplers: async (change: { backend?: string; manual?: boolean; visible?: string[] }) =>
            (await client.send('settings.samplers', change)).ok,
        resetSamplers: async (backend?: string) =>
            (await client.send('settings.samplers.reset', backend === undefined ? {} : { backend })).ok,
        importSamplers: async (byBackend: Record<string, { manual: boolean; visible: string[] }>) =>
            (await client.send('settings.samplers.import', byBackend)).ok,
        watchSamplers(run: () => void) {
            createRoot(() => {
                const key = createMemo(() => JSON.stringify([view()?.samplerSelects, view()?.api.textgen]));
                createEffect(
                    key,
                    () => {
                        run();
                    },
                    { defer: true },
                );
            });
        },
        shown: () => view(),
        value: valueAt,
        setValue: async (path: string, value: unknown) => {
            const setting = settingAtPath(path);
            return setting !== undefined && (await set(setting, value)).ok;
        },
        fitContext: async (size: number) => (await client.send('settings.fitContext', { size })).ok,
        mirror(path: string, apply: (value: unknown) => void) {
            createRoot(() => {
                const value = createMemo(() => valueAt(path));
                createEffect(value, (current) => {
                    if (current !== undefined) apply(current);
                });
            });
        },
        reread: () => client.reread(VIEW),
        // Checks the connection again (`settings.live.recheck`); `force`, as the user asked, past every source's cache.
        // Resolves to whether the server took the request.
        refreshConnection: async (force = true) => (await client.send('settings.live.recheck', { force })).ok,
        // Calls `run` with the connection status (LIVE_VIEW) now and whenever it changes; undefined until read.
        followConnection(run: (status: ConnectionStatus | undefined) => void) {
            createRoot(() => {
                const status = createMemo(() => {
                    const current = live()?.status?.status;
                    return current === undefined ? undefined : JSON.stringify(current);
                });
                createEffect(status, (json) => {
                    run(json === undefined ? undefined : (JSON.parse(json) as ConnectionStatus));
                });
            });
        },
        // Calls `run` with a copy of `held` from the first view and again whenever `held` changes.
        followHeld(run: (held: HeldSettings) => void) {
            createRoot(() => {
                const held = createMemo(() => {
                    const current = view();
                    return current ? JSON.stringify(current.held) : undefined;
                });
                createEffect(held, (json) => {
                    if (json !== undefined) run(JSON.parse(json) as HeldSettings);
                });
            });
        },
        watch(paths: string[], run: () => void) {
            createRoot(() => {
                const values = paths.map((path) => createMemo(() => valueAt(path)));
                createEffect(
                    () => values.map((value) => value()),
                    () => {
                        run();
                    },
                    { defer: true },
                );
            });
        },
    };
}
