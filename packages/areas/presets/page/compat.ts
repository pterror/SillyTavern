import type { Client } from '@st/page/client';
import { exportedFiles, importWarnings } from '../protocol.ts';
import type { UpstreamKind } from '../protocol.ts';

/** What the old page asks of presets: switching one on, and upstream's formatting files in and out. */
export function presetsCompat(client: Client) {
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw new Error(result.error);
        return result.outcome;
    };
    return {
        switchOn: async (name: string) => {
            await send('presets.all.switchOn', { name });
        },
        /** Answers what of the file couldn't be imported. */
        importUpstream: async (kind: UpstreamKind, name: string, file: Record<string, unknown>) =>
            importWarnings(await send('presets.upstream.import', { kind, name, file })),
        exportUpstream: async (kinds: UpstreamKind[]) =>
            exportedFiles(await send('presets.upstream.export', { kinds })),
    };
}

export type PresetsCompat = ReturnType<typeof presetsCompat>;
