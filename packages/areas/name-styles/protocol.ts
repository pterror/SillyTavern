import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import { RENDERED_VIEW, NAME_STYLE_STATES, MARK_STYLES } from '@st/protocol/name-styles';
import type {
    Declaration,
    FontFace,
    NameStyles,
    NameStyleState,
    MarkState,
    Named,
    PictureCrop,
    ResolvedMark,
} from '@st/protocol/name-styles';
import {
    CSS_LENGTH_AT_MOST,
    DECLARATIONS_PER_LAYER_AT_MOST,
    NOTE_LENGTH_AT_MOST,
    SHARED_NAME_STYLE_ID,
    SHARED_NAME_STYLE_NAME_AT_MOST,
} from './name-style.ts';
import type { Rejection, StoredNameStyle, StoredMark } from './name-style.ts';

export const PAGE: PageSpec = { id: 'nameStyles', actsOnChat: false };

export type { Rejection, StoredNameStyle, StoredMark };

export const NAME_STYLE_VIEW = 'nameStyles.nameStyle';
// The theme settings' part: the trigger mark and the user's own shared looks.
export const THEME_VIEW = 'nameStyles.theme';
export { RENDERED_VIEW };

// Distinct shared looks one resolution reads, at two reads each; past them a name is drawn without the rest.
export const SHARED_NAME_STYLES_PER_RESOLUTION = 64;
// One resolution's reads besides one per thing drawn: the theme (the user's looks and its field), the world's look, and
// the shared looks.
export const NAME_STYLE_FIXED_READS = 3 + 2 * SHARED_NAME_STYLES_PER_RESOLUTION;
export const FONT_BYTES_AT_MOST = 4 * 1024 * 1024;
export { IMAGE_BYTES_AT_MOST } from './name-style.ts';

export type ThingKind = 'entry' | 'world' | 'character' | 'persona' | 'bookmark' | 'tag' | 'group';

// `world` null: the user's, available in every world.
export type SharedNameStyleRef = { id: string; world: string | null };

export type SharedNameStyleItem = SharedNameStyleRef & { name: string };

// `name` null: the thing names a shared look that is gone or isn't available to it.
export type UsedNameStyle = SharedNameStyleRef & { name: string | null; nameStyle: StoredNameStyle | null };

// `family`: what a look's font-family draws it as; `face`: its @font-face, for an uploaded font.
export type FontItem = { id: string; name: string; uploaded: boolean; family: string; face: FontFace | null };

export type Level = { theme: true } | { thing: string } | { shared: SharedNameStyleRef };

// The levels a thing's look resolves through, least specific first: the theme, its world's shared looks and its world
// (when it has one and isn't it), the shared looks it uses, the thing. `by` says whose a shared look's use is.
export type LevelItem =
    | { kind: 'theme'; level: { theme: true } }
    | { kind: 'world'; level: { thing: string }; name: string }
    | { kind: 'shared'; level: { shared: SharedNameStyleRef }; name: string | null; by: 'world' | 'thing' }
    | { kind: 'thing'; level: { thing: string } };

// A declaration as a state shows it (that state's layer over the ones below it): the layer it comes from and the level
// that sets it, an index into `levels`.
export type EffectiveDeclaration = Declaration & { state: NameStyleState; level: number };

export type Placed<T> = { value: T; level: number };

// `own`: the URL of the thing's own picture (none for what has no picture); `image` and `crop`: what its small picture
// shows instead, from its own look.
export type Placement = {
    before: Placed<boolean> | null;
    after: Placed<boolean> | null;
    note: Placed<string> | null;
};

export type SmallPicture = { own: string | null; image: string | null; crop: PictureCrop | null };

// The trigger mark as the theme stores it and as each state draws it.
export type MarkView = { stored: StoredMark; effectiveMark: ResolvedMark };

export type ThemeView = { mark: MarkView; shared: SharedNameStyleItem[] };

export type NameStyleView =
    | {
          thing: string;
          kind: ThingKind;
          world: string | null;
          named: Named;
          picture: SmallPicture;
          levels: LevelItem[];
          effectiveDeclarations: Record<NameStyleState, EffectiveDeclaration[]>;
          placement: Placement;
          own: StoredNameStyle;
          uses: UsedNameStyle[];
          available: SharedNameStyleItem[];
          fonts: FontItem[];
          mark: MarkView;
          nameStyles: NameStyles;
      }
    | { thing: null };

export const thingId = v.pipe(v.string(), v.regex(/^(\d+|bookmark-\d+)$/));
const entityId = v.pipe(v.string(), v.regex(/^\d+$/));
const sharedId = v.pipe(v.string(), v.regex(SHARED_NAME_STYLE_ID));
const sharedRef = v.object({ id: sharedId, world: v.nullable(entityId) });
const level = v.union([
    v.strictObject({ theme: v.literal(true) }),
    v.strictObject({ thing: thingId }),
    v.strictObject({ shared: sharedRef }),
]);
const state = v.picklist(NAME_STYLE_STATES);
const declaration = v.object({ property: v.pipe(v.string(), v.maxLength(64)), value: v.string() });
const unit = v.pipe(v.number(), v.minValue(0), v.maxValue(1));
const crop = v.object({ x: unit, y: unit, width: unit, height: unit });
const sharedName = v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'A shared look needs a name.'),
    v.maxLength(SHARED_NAME_STYLE_NAME_AT_MOST),
);

const markLayerChange = v.partial(
    v.object({
        style: v.nullable(v.picklist(MARK_STYLES)),
        color: v.nullable(v.pipe(v.string(), v.maxLength(200))),
        opacity: v.nullable(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    }),
);
const markChange = {
    rest: markLayerChange,
    earlierReply: markLayerChange,
    messageHover: markLayerChange,
    wordHover: markLayerChange,
} satisfies Record<MarkState, unknown>;

export const actions = {
    'nameStyles.open': v.object({ thing: thingId }),
    'nameStyles.close': v.object({}),
    'nameStyles.setDeclarations': v.object({
        level,
        state,
        set: v.pipe(v.array(declaration), v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST)),
        reset: v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST)),
    }),
    // The state's layer as the thing shows it: a declaration typed goes to the level that sets it, a new one to `newAt`;
    // each of `replaces` the text leaves out is taken off the level that sets it.
    'nameStyles.writeCss': v.object({
        thing: thingId,
        state,
        css: v.pipe(v.string(), v.maxLength(CSS_LENGTH_AT_MOST)),
        replaces: v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST)),
        newAt: level,
    }),
    // Each state's settings: a value sets it, null leaves it to the state below.
    'nameStyles.setMark': v.object({ change: v.partial(v.object(markChange)) }),
    'nameStyles.resetMark': v.object({}),
    'nameStyles.setPicture': v.object({ level, before: v.nullable(v.boolean()), after: v.nullable(v.boolean()) }),
    'nameStyles.setNote': v.object({ level, note: v.nullable(v.pipe(v.string(), v.maxLength(NOTE_LENGTH_AT_MOST))) }),
    'nameStyles.makeShared': v.object({ name: sharedName, world: v.nullable(entityId), usedBy: v.nullable(thingId) }),
    'nameStyles.renameShared': v.object({ shared: sharedRef, name: sharedName }),
    'nameStyles.deleteShared': v.object({ shared: sharedRef }),
    'nameStyles.moveShared': v.object({ shared: sharedRef, to: v.nullable(entityId) }),
    'nameStyles.use': v.object({ thing: thingId, shared: sharedId, before: v.nullable(sharedId) }),
    'nameStyles.stopUsing': v.object({ thing: thingId, shared: sharedId }),
    // Moves what `what` names from the level that shows it to another (a new shared look, made in the same request);
    // moving it to a less specific level takes it off the one it was on.
    'nameStyles.applyTo': v.object({
        thing: thingId,
        what: v.union([
            v.strictObject({
                state,
                properties: v.pipe(
                    v.array(v.pipe(v.string(), v.maxLength(64))),
                    v.minLength(1),
                    v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST),
                ),
            }),
            v.strictObject({ picture: v.literal(true) }),
            v.strictObject({ note: v.literal(true) }),
        ]),
        from: level,
        to: v.union([
            level,
            v.strictObject({ newShared: v.object({ name: sharedName, world: v.nullable(entityId) }) }),
        ]),
    }),
    'nameStyles.cropPicture': v.object({ thing: thingId, crop: v.nullable(crop) }),
    'nameStyles.useOwnPicture': v.object({ thing: thingId }),
    'nameStyles.uploadPicture': v.object({ thing: thingId }),
    'nameStyles.uploadFont': v.object({
        world: entityId,
        name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    }),
} satisfies ActionSchemas;
