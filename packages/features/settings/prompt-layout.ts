import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

// What `prompt/layout` holds: the one structure every prompt is built from, whatever API it goes to. A list of
// sections in the order siblings are sent; `parent` makes it a tree.

export type LayoutRole = 'system' | 'user' | 'assistant';

/** `empty`: the id of a section that isn't sent, or has no text. */
export type LayoutCondition =
    | { readonly types: readonly string[] }
    | { readonly empty: string }
    | { readonly not: LayoutCondition }
    | { readonly all: readonly LayoutCondition[] }
    | { readonly any: readonly LayoutCondition[] };

export interface LayoutSection {
    /** One of LAYOUT_PLACES, filled by the app, or the user's own. */
    readonly id: string;
    /** Only the user's own have one. */
    readonly name?: string;
    readonly text?: string;
    /** Default system. */
    readonly role?: LayoutRole;
    /** Text around what the section holds, which goes where `{{content}}` is. Only sent when it holds something. */
    readonly format?: string;
    readonly when?: LayoutCondition;
    /** The section this is part of: a group, or the chat history for a place among the messages. */
    readonly parent?: string;
    /** Among the messages: how many come after it. */
    readonly at?: { readonly fromEnd: number };
    /** Among those at one depth, lower first. Default DEFAULT_ORDER. */
    readonly order?: number;
    readonly enabled?: false;
    /** The character's own text doesn't replace it. */
    readonly noOverride?: true;
}

export const DEFAULT_ORDER = 100;
export const HISTORY = 'chat_history';
export const EXAMPLES = 'chat_examples';

/** What the app fills. A layout without one of them doesn't send it. */
export const LAYOUT_PLACES = {
    extension_prompts_before: text`Notes before the system prompt`,
    system_prompt: text`System prompt`,
    extension_prompts_after: text`Notes after the system prompt`,
    world_info_before: text`Lorebook entries before the character`,
    persona_description: text`Persona`,
    char_description: text`Description`,
    char_personality: text`Personality`,
    scenario: text`Scenario`,
    world_info_after: text`Lorebook entries after the character`,
    chat_examples: text`Example messages`,
    chat_history: text`Chat history`,
    post_history_instructions: text`After the chat`,
} as const satisfies Record<string, Text>;
export type LayoutPlace = keyof typeof LAYOUT_PLACES;

export const isPlace = (id: string): id is LayoutPlace => Object.hasOwn(LAYOUT_PLACES, id);

/** Whether the character can have a text of its own for it. */
export const isOverridable = (id: string): boolean => id === 'system_prompt' || id === 'post_history_instructions';

const ROLES: readonly unknown[] = ['system', 'user', 'assistant'];
const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function isCondition(value: unknown): value is LayoutCondition {
    if (!isObject(value)) return false;
    if ('types' in value) return Array.isArray(value['types']) && value['types'].every((t) => typeof t === 'string');
    if ('empty' in value) return typeof value['empty'] === 'string';
    if ('not' in value) return isCondition(value['not']);
    const list = value['all'] ?? value['any'];
    return Array.isArray(list) && list.every(isCondition);
}

/** Why `value` can't be a layout, or null if it can. */
export function layoutProblem(value: unknown): string | null {
    if (!Array.isArray(value)) return 'A prompt layout is a list of sections.';
    const byId = new Map<string, LayoutSection>();
    for (const section of value as unknown[]) {
        if (!isObject(section) || typeof section['id'] !== 'string' || section['id'] === '')
            return 'Every section needs an id.';
        const { id, role, at, when, parent, order } = section;
        if (byId.has(id as string)) return `Two sections have the id ${id as string}.`;
        for (const key of ['name', 'text', 'format'])
            if (section[key] !== undefined && typeof section[key] !== 'string')
                return `${key} of ${id as string} isn’t text.`;
        if (role !== undefined && !ROLES.includes(role)) return `${id as string} has an unknown role.`;
        if (order !== undefined && !Number.isFinite(order)) return `The order of ${id as string} isn’t a number.`;
        if (at !== undefined && !(isObject(at) && Number.isInteger(at['fromEnd']) && (at['fromEnd'] as number) >= 0))
            return `The depth of ${id as string} isn’t a whole number from 0.`;
        if (when !== undefined && !isCondition(when)) return `${id as string} has an unknown condition.`;
        if (parent !== undefined && (id === HISTORY || id === EXAMPLES)) return 'Messages can’t be part of a section.';
        byId.set(id as string, section as unknown as LayoutSection);
    }
    for (const section of byId.values()) {
        const seen = new Set([section.id]);
        for (let up = section.parent; up !== undefined; up = byId.get(up)?.parent) {
            if (!byId.has(up)) return `${section.id} is part of ${up}, which doesn’t exist.`;
            if (up === EXAMPLES) return 'Nothing can be part of the example messages.';
            if (seen.has(up)) return `${section.id} is part of itself.`;
            seen.add(up);
        }
    }
    return null;
}

/** Whether the section and all it is part of are switched on. */
export function isOn(layout: readonly LayoutSection[], section: LayoutSection): boolean {
    const seen = new Set<string>();
    let at: LayoutSection | undefined = section;
    while (at !== undefined && !seen.has(at.id)) {
        if (at.enabled === false) return false;
        seen.add(at.id);
        if (at.parent === undefined) return true;
        const { parent }: LayoutSection = at;
        at = layout.find(({ id }) => id === parent);
    }
    return false;
}

/** The places the layout lacks or has switched off, so that what goes there isn't sent. */
export function missingPlaces(layout: unknown): LayoutPlace[] {
    const sections = Array.isArray(layout) ? (layout as LayoutSection[]) : [];
    return (Object.keys(LAYOUT_PLACES) as LayoutPlace[]).filter(
        (place) => !sections.some((section) => section.id === place && isOn(sections, section)),
    );
}
