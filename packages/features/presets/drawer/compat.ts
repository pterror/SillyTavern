import { createEffect, createMemo, createRoot } from 'solid-js';
import type { Client } from '@st/page/client';
import { VIEW, exportedFiles, importWarnings } from '../protocol.ts';
import type { AnyPreset, PresetsView, UpstreamKind } from '../protocol.ts';

/** Preset access for old code: the preset list, its changes, and upstream file import/export. */
export function presetsCompat(client: Client) {
    const view = client.view<PresetsView>(VIEW);
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw new Error(result.error);
        return result.outcome;
    };
    return {
        /** [] until the view loads. */
        all: (): AnyPreset[] => view()?.all ?? [],
        /** Calls `run` on first load and on each change of the list. */
        watch(run: () => void) {
            createRoot(() => {
                const list = createMemo(() => {
                    const current = view();
                    return current ? JSON.stringify(current.all) : undefined;
                });
                createEffect(list, (json) => {
                    if (json !== undefined) run();
                });
            });
        },
        /** Writes preset `name`'s settings, creating it if missing. */
        put: async (name: string, settings: Record<string, unknown>, overwrite: boolean) => {
            await send('presets.all.import', { name, settings, overwrite });
        },
        remove: async (name: string) => {
            await send('presets.all.delete', { name });
        },
        switchOn: async (name: string, { show = false }: { show?: boolean } = {}) => {
            await send('presets.all.switchOn', { name, show });
        },
        /** Resolves to warnings for parts that couldn't be imported. */
        importUpstream: async (kind: UpstreamKind, name: string, file: Record<string, unknown>) =>
            importWarnings(await send('presets.upstream.import', { kind, name, file })),
        exportUpstream: async (kinds: UpstreamKind[]) => {
            const outcome = await send('presets.upstream.export', { kinds });
            return { files: exportedFiles(outcome), warnings: importWarnings(outcome) };
        },
    };
}

export type PresetsCompat = ReturnType<typeof presetsCompat>;
