// The places a story string (`context/prompts` in the order of `context/prompt_order`) can give to what would otherwise
// be left out of a text completion prompt. Examples aren't among them: they are sent whether or not it places them.
export const STORY_PLACES = [
    'system_prompt',
    'world_info_before',
    'world_info_after',
    'char_description',
    'char_personality',
    'scenario',
    'persona_description',
    'extension_prompts_before',
    'extension_prompts_after',
] as const;
export type StoryPlace = (typeof STORY_PLACES)[number];

const idsOf = (list: unknown, isIn: (each: Record<string, unknown>) => boolean): Set<unknown> =>
    new Set(
        (Array.isArray(list) ? list : []).flatMap((each: unknown) =>
            each !== null && typeof each === 'object' && isIn(each as Record<string, unknown>)
                ? [(each as Record<string, unknown>)['identifier']]
                : [],
        ),
    );

/** The places a story string lacks or has switched off. */
export function missingStoryPlaces(prompts: unknown, order: unknown): StoryPlace[] {
    const held = idsOf(prompts, () => true);
    const on = idsOf(order, (each) => each['enabled'] === true);
    return STORY_PLACES.filter((place) => !held.has(place) || !on.has(place));
}
