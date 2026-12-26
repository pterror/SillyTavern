import { createSignal } from 'solid-js';
import { chooseFiles } from '@st/kit';
import type { AppClient, AppNotices } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { FAILURES_MAX, IMPORTED_EXTENSIONS } from '../protocol.ts';
import type { Imported, Job, NewCharacter, Started } from '../protocol.ts';
import { alreadyText, failureLines, greetingsText, importedText } from './jobs.ts';
import type { Failure } from './jobs.ts';

const IN_FLIGHT = 4;
const ACCEPTED = IMPORTED_EXTENSIONS.map((extension) => `.${extension}`).join(',');

const isImported = ({ name }: Upload) => {
    const extension = name.split('.').at(-1)?.toLowerCase();
    return IMPORTED_EXTENSIONS.some((each) => each === extension);
};

export type ImportTo = {
    /** The character whose card is replaced. */
    over?: string | undefined;
    /** Given to what is imported. */
    tags?: readonly string[] | undefined;
    /** Shows the last character imported. */
    reveal?: ((character: string) => void) | undefined;
};

export type Imports = ReturnType<typeof createImports>;

/** Imports characters, one or many at a time, and says what came of it. */
export function createImports(options: { client: AppClient; notices: AppNotices }) {
    const { client, notices } = options;
    // The downloads asked for here, by job.
    const downloads = new Map<string, ImportTo>();

    /** Resolves once all of them are done. */
    const files = async (chosen: readonly Upload[], { over, tags = [], reveal }: ImportTo = {}): Promise<void> => {
        for (const file of chosen)
            if (!isImported(file))
                notices.show({ tone: 'warning', text: text`Unsupported file type: ${file.name as Data}` });
        const wanted = chosen.filter(isImported);
        if (wanted.length === 0) return;
        const outcomes: (Imported | Failure)[] = [];
        const [count, setCount] = createSignal(0);
        const isMany = wanted.length > 1;
        const close = isMany
            ? notices.show({
                  tone: 'info',
                  lasting: true,
                  get text() {
                      return text`Importing characters… ${count()} of ${wanted.length}`;
                  },
              })
            : () => {};
        let next = 0;
        const go = async () => {
            while (next < wanted.length) {
                const at = next++;
                const file = wanted[at]!;
                // oxlint-disable-next-line no-await-in-loop -- `IN_FLIGHT` at a time
                const sent = await client.send(
                    'characters.import',
                    { tags: [...tags], ...(over === undefined ? {} : { over }) },
                    file,
                );
                outcomes[at] = sent.ok ? (sent.outcome as Imported) : { name: file.name as Data, reason: sent.error };
                setCount((now) => now + 1);
            }
        };
        await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, wanted.length) }, go));
        close();

        const failures = outcomes.filter((each): each is Failure => 'reason' in each);
        const imported = outcomes.filter(
            (each): each is NewCharacter & { droppedGreetings: number; duplicate: false } =>
                'duplicate' in each && !each.duplicate,
        );
        const last = imported.at(-1);
        if (last && imported.length === 1) notices.show({ tone: 'ok', text: importedText(last, over !== undefined) });
        else if (last) notices.show({ tone: 'ok', text: text`Imported ${imported.length} characters` });
        const dropped = imported.reduce((sum, { droppedGreetings }) => sum + droppedGreetings, 0);
        if (dropped > 0) notices.show({ tone: 'info', text: greetingsText(dropped) });
        const already = outcomes.length - failures.length - imported.length;
        if (already > 0) notices.show({ tone: 'info', text: alreadyText(already) });
        if (failures.length > 0) {
            const lines = failureLines(failures.slice(0, FAILURES_MAX), failures.length);
            notices.show({ tone: 'error', text: text`Not imported:\n${lines}`, lasting: isMany });
        }
        if (last) reveal?.(last.character);
    };

    return {
        files,
        /** Asks for the files. */
        async choose(to: ImportTo = {}): Promise<void> {
            const chosen = await chooseFiles({ accept: ACCEPTED, multiple: to.over === undefined });
            await files(chosen as unknown as readonly Upload[], to);
        },
        /** The server gets what is at `sources`: URLs, or the sites' own ids. Resolves to why it won't, or null. */
        async download(sources: readonly string[], to: ImportTo = {}): Promise<string | null> {
            const sent = await client.send('characters.download', {
                sources: [...sources],
                tags: [...(to.tags ?? [])],
                ...(to.over === undefined ? {} : { over: to.over }),
            });
            if (!sent.ok) return sent.error;
            downloads.set((sent.outcome as Started).job, to);
            return null;
        },
        /** For `watchJobs`. */
        finished({ id, last }: Job) {
            const to = downloads.get(id);
            downloads.delete(id);
            if (last) to?.reveal?.(last.character);
        },
    };
}
