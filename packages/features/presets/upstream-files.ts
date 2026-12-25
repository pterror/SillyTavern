import type { ImportKind } from './protocol.ts';

type File = Record<string, unknown>;
export type UpstreamPart = { readonly kind: ImportKind; readonly name: string; readonly file: File };

const isFile = (value: unknown): value is File => typeof value === 'object' && value !== null && !Array.isArray(value);
const every = (file: File, ...keys: string[]) => keys.every((key) => Object.hasOwn(file, key));
const some = (file: File, ...keys: string[]) => keys.some((key) => Object.hasOwn(file, key));

// Upstream's files don't say what they are, so their keys tell. In order: this app's context templates have `prompts` as
// a chat completion preset does, and KoboldAI's sampler keys are also those of text completion but for `typical`, which
// that names `typical_p`.
const TELLS: readonly (readonly [ImportKind, (file: File) => boolean])[] = [
    ['instruct', (file) => every(file, 'input_sequence', 'output_sequence')],
    [
        'context',
        (file) =>
            some(file, 'story_string') || (some(file, 'prompts') && some(file, 'chat_start', 'example_separator')),
    ],
    [
        'openai',
        (file) =>
            some(file, 'chat_completion_source', 'openai_max_context', 'openai_max_tokens') || some(file, 'prompts'),
    ],
    ['reasoning', (file) => every(file, 'prefix', 'suffix', 'separator')],
    ['theme', (file) => some(file, 'main_text_color', 'blur_tint_color')],
    ['novel', (file) => every(file, 'temperature') && some(file, 'phrase_rep_pen', 'repetition_penalty_frequency')],
    ['kobold', (file) => every(file, 'temp', 'rep_pen', 'typical') && !some(file, 'typical_p')],
    ['preset', (file) => every(file, 'temp') && some(file, 'top_p', 'top_k', 'rep_pen')],
    ['sysprompt', (file) => typeof file['content'] === 'string' && some(file, 'name', 'post_history')],
];
const kindOf = (file: File): ImportKind | undefined => TELLS.find(([, tells]) => tells(file))?.[0];

// The parts of a file holding several, by upstream's name of each.
const PARTS = ['instruct', 'context', 'sysprompt', 'preset', 'reasoning'] as const;

// Presets are named as upstream's files were: without what file names can't have.
const nameOf = (file: File, otherwise: string): string => {
    const named = typeof file['name'] === 'string' ? file['name'].replace(/[/?<>\\:*|"]/g, '_').trim() : '';
    return named === '' ? otherwise : named;
};

/** The presets in the parsed JSON of an upstream file named `fileName`; [] if it is none. */
export function upstreamPartsOf(data: unknown, fileName: string): UpstreamPart[] {
    if (!isFile(data)) return [];
    // What the prompt manager exports: `{ version, type, data: { prompts, prompt_order } }`.
    if (isFile(data['data']) && some(data['data'], 'prompts')) return upstreamPartsOf(data['data'], fileName);
    const otherwise = fileName.replace(/\.(json|settings)$/i, '').trim() || 'Imported';
    const kind = kindOf(data);
    if (kind !== undefined) return [{ kind, name: nameOf(data, otherwise), file: data }];
    return PARTS.flatMap((part) => {
        const file = data[part];
        return isFile(file) && kindOf(file) === part ? [{ kind: part, name: nameOf(file, otherwise), file }] : [];
    });
}
