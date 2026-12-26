import type { PickerOption } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import type { Payload } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { FOUND_VIEW } from '../protocol.ts';
import type { actions, FoundView, Tag } from '../protocol.ts';

type Actions = typeof actions;
export type Send = <T extends keyof Actions>(type: T, payload: Payload<Actions, T>) => Promise<ActionResult>;

/** Rejects with why it was refused, for the control that asked to show. */
export async function done(sent: Promise<ActionResult>): Promise<unknown> {
    const result = await sent;
    if (!result.ok) throw text`${result.error as Data}`;
    return result.outcome;
}

/** Resolves to the tags with `search` in their name; none if a later search took its place. */
export function findTags(client: AppClient) {
    const found = client.view<FoundView>(FOUND_VIEW);
    return async (search: string, others = false): Promise<readonly Tag[]> => {
        await done(client.send('tags.find', { search, others }));
        const view = found();
        return view?.search === search ? view.tags : [];
    };
}

/** By name, as what is typed is one too. */
export const optionOf = (tag: Pick<Tag, 'name' | 'thing'>): PickerOption => ({
    id: tag.name,
    label: text`${tag.name}`,
    look: tag.thing,
});
