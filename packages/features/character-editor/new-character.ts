import * as v from 'valibot';
import { crop, greetingOfKey } from './protocol.ts';
import type { CardValue, Part, TextField, ValueField } from './protocol.ts';
import type { CharacterPorts, GreetingList, Ports } from './server.ts';

const cardValue = v.union([v.string(), v.number(), v.boolean(), v.null()]);

// A new character, owned by its tab until created. `values`: by field; a missing field has the card default.
// `greetings`, `defaultId`, `nextId`: as on a card. `shown`: the greeting the pager
// shows, null for the first, set by the move with order `shownOrder` (`characterEditor.showGreeting`). `changes`:
// count of field and greeting text changes, which is also the latest change id. `last`: per part, its latest change id.
export const newCharacter = v.object({
    name: v.string(),
    values: v.record(v.string(), cardValue),
    fav: v.boolean(),
    world: v.nullable(v.string()),
    extraBooks: v.array(v.string()),
    tags: v.array(v.string()),
    // Missing in a draft stored before tag uses could be switched.
    tagUses: v.optional(v.record(v.string(), v.boolean())),
    crop: v.nullable(crop),
    greetings: v.array(v.object({ id: v.number(), text: v.string() })),
    defaultId: v.nullable(v.number()),
    nextId: v.number(),
    shown: v.nullable(v.number()),
    shownOrder: v.number(),
    changes: v.number(),
    last: v.record(v.string(), v.string()),
});
export type NewCharacter = v.InferOutput<typeof newCharacter>;

export const emptyCharacter = (): NewCharacter => ({
    name: '',
    values: {},
    fav: false,
    world: null,
    extraBooks: [],
    tags: [],
    tagUses: {},
    crop: null,
    greetings: [],
    defaultId: null,
    nextId: 0,
    shown: null,
    shownOrder: 0,
    changes: 0,
    last: {},
});

// Falls back to the card default: '' for a text field, null for a value field.
export const valueOf = (character: NewCharacter, field: TextField | ValueField): CardValue =>
    character.values[field] ?? (field.startsWith('depth_prompt_') || field === 'talkativeness' ? null : '');

const same = (a: CardValue, b: CardValue) => JSON.stringify(a) === JSON.stringify(b);

// `CharacterPorts` over a new character held via `get`/`set`. There is no store history: `edit` returns the overwritten
// value (`Written.before`), and since only the tab writes the character, a part's current value is what its newest
// step left (`around`'s `after`).
export function newCharacterPorts(
    ports: Pick<Ports, 'changeGreetingList' | 'hashGreeting'>,
    get: () => NewCharacter,
    set: (character: NewCharacter) => void,
): CharacterPorts {
    const listOf = (now: NewCharacter): GreetingList => ({
        greetings: now.greetings,
        defaultId: now.defaultId,
        nextId: now.nextId,
    });
    // Undefined for a deleted greeting.
    const partOf = (now: NewCharacter, part: Part): CardValue | undefined => {
        const id = greetingOfKey(part);
        if (id === null) return valueOf(now, part as TextField | ValueField);
        return now.greetings.find((each) => each.id === id)?.text;
    };
    return {
        readCard: async () => {
            const now = get();
            return {
                picture: null,
                name: now.name,
                values: now.values as never,
                fav: now.fav,
                lorebook: null,
                extraBooks: [],
                hasSource: false,
            };
        },
        edit: async (_who, _character, part, decide) => {
            const now = get();
            const current = partOf(now, part);
            if (current === undefined) return 'gone';
            const decided = decide(current);
            if ('refused' in decided) return decided;
            const { value } = decided;
            const previous = now.last[part] ?? null;
            if (same(value, current)) return { change: null, previous, value: current };
            const id = greetingOfKey(part);
            if (id !== null) {
                if (value === '') return { blank: true };
                const other = now.greetings.find((each) => each.id !== id && each.text === value);
                if (other) return { same: other.id };
            }
            const change = String(now.changes + 1);
            const greetings =
                id === null
                    ? now.greetings
                    : now.greetings.map((each) => (each.id === id ? { id, text: String(value) } : each));
            const values = id === null ? { ...now.values, [part]: value } : now.values;
            set({ ...now, values, greetings, changes: now.changes + 1, last: { ...now.last, [part]: change } });
            return { change, previous, value, before: current };
        },
        around: async (_user, _character, part) => {
            const after = partOf(get(), part);
            return after === undefined ? null : { before: null, after };
        },
        readGreetings: async () => {
            const now = get();
            const list = now.greetings.map((each) => ({ ...each, hash: ports.hashGreeting(each.text) }));
            return { list, defaultId: now.defaultId };
        },
        shownGreeting: async () => get().shown,
        showGreeting: async (_context, _character, id, hash, order) => {
            const now = get();
            const greeting = now.greetings.find((each) => each.id === id);
            if (!greeting || ports.hashGreeting(greeting.text) !== hash) return false;
            if (order >= now.shownOrder) set({ ...now, shown: id, shownOrder: order });
            return true;
        },
        changeGreetings: async (_context, _character, change) => {
            const now = get();
            const changed = ports.changeGreetingList(listOf(now), change);
            if (!changed.ok) {
                return {
                    ok: false,
                    reason: changed.reason,
                    ...(changed.sameId === undefined ? {} : { same: changed.sameId }),
                };
            }
            set({ ...now, ...changed.list });
            return changed.id === undefined ? { ok: true } : { ok: true, id: changed.id };
        },
    };
}
