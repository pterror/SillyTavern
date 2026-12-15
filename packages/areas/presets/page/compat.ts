import { createEffect, createMemo, createRoot } from 'solid-js';
import type { Client } from '@st/page/client';
import { VIEW, exportedFiles, importWarnings } from '../protocol.ts';
import type { AnyPreset, PresetsView, UpstreamKind } from '../protocol.ts';

/** What the old page asks of presets: the list of every preset and its changes, and upstream's files in and out. */
export function presetsCompat(client: Client) {
    const view = client.view<PresetsView>(VIEW);
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw new Error(result.error);
        return result.outcome;
    };
    return {
        /** Every preset, by name; none until the list is read. */
        all: (): AnyPreset[] => view()?.all ?? [],
        /** Runs `run` each time the list changes, after it is first read. */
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
        /** Stores the preset's statements of settings, a new preset if none has the name. */
        put: async (name: string, settings: Record<string, unknown>, overwrite: boolean) => {
            await send('presets.all.import', { name, settings, overwrite });
        },
        remove: async (name: string) => {
            await send('presets.all.delete', { name });
        },
        switchOn: async (name: string, { show = false }: { show?: boolean } = {}) => {
            await send('presets.all.switchOn', { name, show });
        },
        /** Answers what of the file couldn't be imported. */
        importUpstream: async (kind: UpstreamKind, name: string, file: Record<string, unknown>) =>
            importWarnings(await send('presets.upstream.import', { kind, name, file })),
        exportUpstream: async (kinds: UpstreamKind[]) =>
            exportedFiles(await send('presets.upstream.export', { kinds })),
    };
}

export type PresetsCompat = ReturnType<typeof presetsCompat>;
