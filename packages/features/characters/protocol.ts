import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import type { Data } from '@st/protocol/text';
import type { NameValues } from '@st/protocol/voice';

// What is done to characters, from any page.

// The work the server goes on with by itself.
export const JOBS_VIEW = 'characters.jobs';

export const LISTS = ['characters', 'personas'] as const;
export type List = (typeof LISTS)[number];

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
const tags = v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(300))), v.maxLength(1000)), []);
const size = v.pipe(v.number(), v.minValue(0));
// In pixels of the picture.
const crop = v.object({ x: size, y: size, width: size, height: size });
export type Crop = v.InferOutput<typeof crop>;

const characters = v.pipe(v.array(id), v.minLength(1));

// What goes along with characters. `alone`, `afterOthers`: those groups of `Linked`. Every other state is named, and
// takes all that follows it: `at` null is a start.
export const along = v.object({
    alone: v.optional(v.boolean(), false),
    afterOthers: v.optional(v.boolean(), false),
    states: v.optional(v.array(v.object({ history: id, at: v.nullable(v.pipe(v.string(), v.minLength(1))) })), []),
    lorebooks: v.optional(v.array(id), []),
});
export type Along = v.InferOutput<typeof along>;

export const IMPORTED_EXTENSIONS = ['json', 'png', 'webp', 'jpg', 'jpeg', 'yaml', 'yml', 'charx', 'byaf'] as const;

export const actions = {
    // To the recycle bin, all of them or, if one is gone, none. `keepPictures`: states that stay go on showing them.
    // Without `along`, nothing is deleted if the characters are in any states (`Deleted`).
    'characters.delete': v.object({
        characters,
        along: v.optional(along),
        keepPictures: v.optional(v.boolean(), true),
    }),
    // Puts the character in these lists and takes it out of the others.
    'characters.listed': v.object({ character: id, lists: v.pipe(v.array(v.picklist(LISTS)), v.minLength(1)) }),
    'characters.favorite': v.object({ character: id, favorite: v.boolean() }),
    // `pastMessages`: what it said before is shown with the new name, too.
    'characters.rename': v.object({
        character: id,
        name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(1000)),
        pastMessages: v.boolean(),
    }),
    // With its lists, tags, lorebooks and settings. The outcome is `Duplicated`.
    'characters.duplicate': v.object({ character: id }),
    // The upload is the picture.
    'characters.picture': v.object({ character: id, crop: v.optional(v.nullable(crop), null) }),
    'characters.removePicture': v.object({ character: id }),
    // Null: the whole picture.
    'characters.crop': v.object({ character: id, crop: v.nullable(crop) }),
    // Its main lorebook; null: none.
    'characters.lorebook': v.object({ character: id, lorebook: v.nullable(id) }),
    // The lorebooks it links to beside the main one: these.
    'characters.lorebooks': v.object({ character: id, lorebooks: v.array(id) }),
    // Whether the styles in its creator's notes apply to the whole app, or only to the notes.
    'characters.globalStyles': v.object({ character: id, allowed: v.boolean() }),
    // Without `swap`, nothing is done if its description names {{char}} or {{user}}. With it, a copy is put there which
    // has them swapped; false: the character itself. The outcome is `PutInPersonas`.
    'characters.putInPersonas': v.object({ character: id, swap: v.optional(v.boolean()) }),
    // The upload is a card, which becomes a character with the card's tags and `tags`, or replaces the card of `over`.
    // The outcome is `Imported`.
    'characters.import': v.object({ over: v.optional(id), tags }),
    // Downloads cards, and lorebooks, and imports them, as a job. `sources`: URLs, or the sites' own ids. The outcome is
    // `Started`.
    'characters.download': v.object({
        sources: v.pipe(
            v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(4000))),
            v.minLength(1),
            v.maxLength(1000),
        ),
        over: v.optional(id),
        tags,
    }),
    // A job that is over isn't listed any more.
    'characters.dismissJob': v.object({ job: v.string() }),
} satisfies ActionSchemas;

export const queries = {
    // `Linked`: what could go along with the characters.
    'characters.linked': v.object({ characters }),
    // `Details`.
    'characters.details': v.object({ character: id }),
    // `HoverCard`.
    'characters.card': v.object({ character: id }),
} satisfies ActionSchemas;

// `messages`: the states but the starts. `atLeast`: there may be more of both; `moreBytes`: than `bytes`.
export type Group = { states: number; messages: number; atLeast: boolean; bytes: number; moreBytes: boolean };
export type Linked = {
    // Nobody else was ever in these.
    alone: Group;
    // Nobody else is in these, but they follow from states someone else was in.
    afterOthers: Group;
    // Others are in these too, or in what follows them. `states`: null if not counted.
    shared: { histories: string[]; states: number | null };
    // `others`: something else uses it too.
    lorebooks: { id: string; name: Data; others: boolean }[];
    // False while the server still works out who is where; what isn't known yet is in `shared`.
    settled: boolean;
};

// The outcome of `characters.delete`. `linked`: what could go along, if `along` was left out and there is any, or if it
// asked for a group while `linked` wasn't `settled`. `name`: of the only one.
export type Deleted = { done: boolean; linked: Linked | null; name: Data | null };

export type Duplicated = { character: string };

// `source`: the page it was downloaded from; null if that isn't known. `globalStyles`: as it is or, if nobody chose, as
// the settings say. `picture`: the whole one's URL, null without one; `crop`: what is shown of it, null for all.
export type Details = {
    source: string | null;
    globalStyles: boolean;
    picture: string | null;
    crop: Crop | null;
    lists: List[];
};

// What tells a character from others at a glance. `file`: its image file's name, by which the user allows it media from other sites. `tags`: but
// those hidden on cards. `last`: the latest message where the character is, as it begins; null if nothing is written.
// `names`: what the names in `notes` stand for; null where no tab asks.
export type HoverCard = {
    name: Data;
    file: string;
    tags: { id: string; name: Data; thing: string }[];
    last: { name: Data; text: Data; date: number | null } | null;
    notes: Data;
    names: NameValues | null;
};

// 'asks': not put there, as its description names {{char}} or {{user}} (`name`: the character's). 'already': it was there.
export type PutInPersonas = { done: 'put' | 'already' } | { done: 'asks'; name: Data };

// `duplicate`: that file was imported before, as this character. `droppedGreetings`: that were in the card twice.
export type NewCharacter = { character: string; name: Data; tagged: boolean };
export type Imported =
    | (NewCharacter & { droppedGreetings: number; duplicate: false })
    | { character: string; duplicate: true };
export type Started = { job: string };

// What a job does, one thing after another. `lorebooks`: gets those that an imported card links to.
export const JOB_KINDS = [
    'favorite',
    'duplicate',
    'persona',
    'tagAdd',
    'tagRemove',
    'tagReset',
    'download',
    'lorebooks',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const FAILURES_MAX = 20;
export type Job = {
    id: string;
    kind: JobKind;
    total: number;
    // `failed` among them.
    done: number;
    failed: number;
    // The first of them, at most `FAILURES_MAX`.
    failures: { name: Data; reason: string }[];
    // 'stopped': it gave up, with the rest not done.
    state: 'running' | 'done' | 'stopped';
    // Of a download: the characters made or replaced, and the last of them.
    imported: number;
    replaced: boolean;
    last: NewCharacter | null;
    // That were there before: characters downloaded, or personas.
    already: number;
    droppedGreetings: number;
    lorebooks: number;
};
// By id: those that run, and those over that nobody dismissed. `run` names the server's run: its jobs end with it.
export type JobsView = { run: string; jobs: Record<string, Job> };
