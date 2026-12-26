import * as v from 'valibot';
import { defineFeature, entity, sessionState } from '@st/server-ui';
import type { ActionResult, Upload, User, ViewContext } from '@st/server-ui';
import type { NameStyles } from '@st/protocol/name-styles';
import { actions, FIND_MAX, FOUND_VIEW, ON_VIEW, VIEW } from './protocol.ts';
import type { FoundView, ManagerView, OnView, Row, Sort, Tag, Use } from './protocol.ts';

export type Asked = { sort: Sort; contains: string; limit: number; cursor: string | null };
// `next`: null at the end. A page may have fewer than `limit` tags, or none, and not be the last.
export type TagPage = { tags: Tag[]; next: string | null };
export type Change = Partial<Pick<Tag, 'name' | 'folder' | 'hidden' | 'personal'>>;

export type Ports = {
    // 'moved': the cursor is of another order.
    page(user: User, asked: Asked): Promise<TagPage | 'moved'>;
    counted(user: User, tags: Tag[]): Promise<Row[]>;
    // Those of `ids` that are there, in that order.
    byIds(user: User, ids: string[]): Promise<Tag[]>;
    named(user: User, name: string): Promise<Tag | null>;
    // Null if the character is gone.
    on(user: User, character: string): Promise<{ tag: Tag; use: Use }[] | null>;
    // `free`: with something after the name if there is one of that name.
    create(user: User, name: string, free: boolean): Promise<Tag>;
    // These resolve to why not, or null.
    edit(user: User, id: string, change: Change): Promise<string | null>;
    move(user: User, id: string, anchor: string, side: 'before' | 'after', sort: Sort): Promise<string | null>;
    assign(user: User, character: string, id: string): Promise<string | null>;
    unassign(user: User, character: string, id: string): Promise<string | null>;
    use(user: User, character: string, id: string, isPublic: boolean): Promise<string | null>;
    delete(user: User, id: string, mergeInto: string | null): Promise<{ into: string | null } | { rejected: string }>;
    unused(user: User): Promise<number>;
    prune(user: User, limit: number): Promise<number>;
    backup(user: User): Promise<string>;
    // Null if the file isn't a backup.
    restore(user: User, file: Upload, overwrite: boolean): Promise<string[] | null>;
    // Moves that failed after they were accepted, latest last.
    failedMoves(user: User): string[];
    dismissFailed(user: User): void;
    sort: {
        read(context: ViewContext): Promise<Sort>;
        write(user: User, sort: Sort): Promise<void>;
    };
    nameStylesOf(context: ViewContext, view: string, things: string[]): Promise<NameStyles>;
};

export const PAGE_SIZE = 100;
// Reads in a row that find nothing before going on is the user's choice.
const FAR = 5;
const OWN_MAX = 50;

const tabState = v.object({
    search: v.string(),
    pages: v.pipe(v.number(), v.integer(), v.minValue(1)),
    // Ids of tags made or renamed here, latest first.
    own: v.array(v.string()),
    of: v.nullable(v.union([v.object({ character: v.string() }), v.object({ ids: v.array(v.string()) })])),
    finding: v.nullable(v.object({ search: v.string(), others: v.boolean() })),
});
type State = v.InferOutput<typeof tabState>;
const fresh: State = { search: '', pages: 1, own: [], of: null, finding: null };

const rowOf = (row: Row): Row => entity(`tags.row:${row.id}`, row);
const tagOf = ({ id, name, thing, folder, hidden, personal }: Tag): Tag =>
    entity(`tags.tag:${id}`, { id, name, thing, folder, hidden, personal });
const thingsOf = (tags: readonly Tag[]) => tags.map((tag) => tag.thing);

export function tagsFeature(ports: Ports) {
    const states = sessionState('tags', tabState);
    const stateOf = ({ session }: ViewContext): State => states.get(session) ?? fresh;
    const change = (context: ViewContext, to: Partial<State>) => {
        states.set(context.session, { ...stateOf(context), ...to });
    };

    // Null if the order changed on the way, so that the next cursor isn't of it.
    const readOnce = async (user: User, asked: Omit<Asked, 'cursor' | 'limit'>, pages: number) => {
        const tags = new Map<string, Tag>();
        const wanted = pages * PAGE_SIZE;
        let cursor: string | null = null;
        let empty = 0;
        while (tags.size < wanted) {
            const page: TagPage | 'moved' = await ports.page(user, { ...asked, limit: PAGE_SIZE, cursor });
            if (page === 'moved') return null;
            for (const tag of page.tags) tags.set(tag.id, tag);
            cursor = page.next;
            if (cursor === null) return { tags: [...tags.values()], more: 'no' as const };
            empty = page.tags.length === 0 ? empty + 1 : 0;
            if (empty >= FAR * pages) return { tags: [...tags.values()], more: 'far' as const };
        }
        return { tags: [...tags.values()], more: 'yes' as const };
    };

    const readManager = async (context: ViewContext): Promise<ManagerView> => {
        const { user } = context;
        const { search, pages, own } = stateOf(context);
        const sort = await ports.sort.read(context);
        const asked = { sort, contains: search.trim() };
        const { tags, more } = (await readOnce(user, asked, pages)) ??
            (await readOnce(user, asked, pages)) ?? { tags: [], more: 'far' as const };
        const listed = new Set(tags.map((tag) => tag.id));
        const mine = await ports.byIds(
            user,
            own.filter((id) => !listed.has(id)),
        );
        const [rows, ownRows, nameStyles] = await Promise.all([
            ports.counted(user, tags),
            ports.counted(user, mine),
            ports.nameStylesOf(context, VIEW, thingsOf([...tags, ...mine])),
        ]);
        return {
            rows: rows.map(rowOf),
            own: ownRows.map(rowOf),
            sort,
            search,
            more,
            failed: ports.failedMoves(user),
            nameStyles,
        };
    };

    const readOn = async (context: ViewContext): Promise<OnView> => {
        const { of } = stateOf(context);
        if (of === null) return null;
        const character = 'character' in of ? of.character : null;
        const tags =
            'ids' in of
                ? (await ports.byIds(context.user, of.ids)).map((tag) => ({
                      tag,
                      use: { public: !tag.personal, switched: false },
                  }))
                : ((await ports.on(context.user, of.character)) ?? []);
        return {
            of: character,
            tags: tags.map(({ tag, use }) => ({ tag: tagOf(tag), use })),
            nameStyles: await ports.nameStylesOf(context, ON_VIEW, thingsOf(tags.map(({ tag }) => tag))),
        };
    };

    const shownIds = async (context: ViewContext): Promise<string[]> => {
        const { of } = stateOf(context);
        if (of === null) return [];
        if ('ids' in of) return of.ids;
        return ((await ports.on(context.user, of.character)) ?? []).map(({ tag }) => tag.id);
    };

    const readFound = async (context: ViewContext): Promise<FoundView> => {
        const { finding } = stateOf(context);
        if (finding === null) return null;
        const { user } = context;
        const search = finding.search.trim();
        const without = new Set(finding.others ? await shownIds(context) : []);
        const sort = await ports.sort.read(context);
        const limit = Math.min(FIND_MAX + without.size, 500);
        const [page, exact] = await Promise.all([
            ports.page(user, { sort, contains: search, limit, cursor: null }),
            search === '' ? null : ports.named(user, search),
        ]);
        const found = new Map<string, Tag>();
        if (exact !== null) found.set(exact.id, exact);
        if (page !== 'moved') for (const tag of page.tags) found.set(tag.id, tag);
        const tags = [...found.values()].filter((tag) => !without.has(tag.id)).slice(0, FIND_MAX);
        return {
            search: finding.search,
            tags: tags.map(tagOf),
            exact: exact !== null,
            nameStyles: await ports.nameStylesOf(context, FOUND_VIEW, thingsOf(tags)),
        };
    };

    // Saves to the store mark the views themselves.
    const done = (why: string | null, own: string): ActionResult =>
        why === null ? { changed: [], own: [own] } : { rejected: why, changed: [own] };
    const keepOwn = (context: ViewContext, id: string) => {
        change(context, { own: [id, ...stateOf(context).own.filter((each) => each !== id)].slice(0, OWN_MAX) });
    };
    const named = async (user: User, name: string): Promise<Tag> =>
        (await ports.named(user, name)) ?? ports.create(user, name, false);

    const feature = defineFeature({
        schemas: actions,
        saves: { 'tags.restore': 'steps', 'tags.assign': 'steps', 'tags.move': 'steps' },
        state: states,
        views: { [VIEW]: readManager, [ON_VIEW]: readOn, [FOUND_VIEW]: readFound },
        actions: {
            'tags.search': async (context, { search }) => {
                change(context, { search, pages: 1 });
                return { changed: [VIEW] };
            },
            'tags.sort': async (context, { sort }) => {
                await ports.sort.write(context.user, sort);
                change(context, { pages: 1 });
                return { changed: [VIEW] };
            },
            'tags.more': async (context) => {
                change(context, { pages: stateOf(context).pages + 1 });
                return { changed: [VIEW] };
            },
            'tags.create': async (context) => {
                const { id } = await ports.create(context.user, 'New Tag', true);
                keepOwn(context, id);
                return { changed: [VIEW], outcome: { id } };
            },
            'tags.edit': async (context, { id, ...edited }) => {
                const why = await ports.edit(context.user, id, edited as Change);
                if (why === null && edited.name !== undefined) keepOwn(context, id);
                return why === null ? { changed: [VIEW] } : { rejected: why, changed: [VIEW] };
            },
            'tags.move': async (context, { id, anchor, side }) => {
                const sort = await ports.sort.read(context);
                const why = await ports.move(context.user, id, anchor, side, sort);
                if (why === null && sort !== 'manual') await ports.sort.write(context.user, 'manual');
                return why === null ? { changed: [VIEW] } : { rejected: why, changed: [VIEW] };
            },
            'tags.delete': async ({ user }, { id, mergeInto }) => {
                const deleted = await ports.delete(user, id, mergeInto);
                if ('rejected' in deleted) return done(deleted.rejected, VIEW);
                return { changed: [], own: [VIEW], outcome: deleted };
            },
            'tags.dismissFailed': async ({ user }) => {
                ports.dismissFailed(user);
                return { changed: [VIEW] };
            },
            'tags.unused': async ({ user }) => ({ changed: [], outcome: await ports.unused(user) }),
            'tags.prune': async ({ user }, { limit }) => {
                const pruned = await ports.prune(user, limit);
                return { changed: [], own: [VIEW], outcome: pruned };
            },
            'tags.backup': async ({ user }) => {
                const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
                return { changed: [], outcome: { fileName: `tags_${day}.json`, json: await ports.backup(user) } };
            },
            'tags.restore': async ({ user, upload }, { overwrite }) => {
                if (upload === null) return { rejected: 'No file was sent.' };
                const warnings = await ports.restore(user, upload, overwrite);
                if (warnings === null) return { rejected: 'That isn’t a backup of tags.' };
                return { changed: [], own: [VIEW], outcome: { warnings } };
            },
            'tags.show': async (context, { of }) => {
                change(context, { of });
                return { changed: [ON_VIEW], opensViews: [ON_VIEW] };
            },
            'tags.find': async (context, finding) => {
                change(context, { finding });
                return { changed: [FOUND_VIEW], opensViews: [FOUND_VIEW] };
            },
            'tags.named': async ({ user }, { name }) => ({
                changed: [],
                outcome: { id: (await named(user, name)).id },
            }),
            'tags.assign': async ({ user }, { character, name }) =>
                done(await ports.assign(user, character, (await named(user, name)).id), ON_VIEW),
            'tags.unassign': async ({ user }, { character, id }) =>
                done(await ports.unassign(user, character, id), ON_VIEW),
            'tags.use': async ({ user }, { character, id, public: isPublic }) =>
                done(await ports.use(user, character, id, isPublic), ON_VIEW),
        },
    });
    return { feature };
}
