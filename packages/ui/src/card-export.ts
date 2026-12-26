import type { ExportFormat } from '@st/characters/page';
import { text } from '@st/protocol/text';

/** Has the browser save a character's card as a file. `headers`: of a request to the server. */
export function cardExport(headers: () => Record<string, string>) {
    return async (character: string, name: string, format: ExportFormat): Promise<void> => {
        const failed = text`The character was not exported.`;
        // oxlint-disable-next-line no-restricted-globals -- a file, which the connection doesn't carry
        const response = await fetch('/api/characters/export', {
            method: 'POST',
            headers: { ...headers(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ character, format }),
        }).catch(() => {
            throw failed;
        });
        if (!response.ok) throw failed;
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = `${name === '' ? 'character' : name}.${format}`;
        link.click();
        URL.revokeObjectURL(url);
    };
}
