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
import type { Data } from '@st/protocol/text';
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
// Theme settings section: the trigger mark and the user's own shared styles.
export const THEME_VIEW = 'nameStyles.theme';
export { RENDERED_VIEW };

// Max distinct shared styles read per resolution (two reads each); names using more are drawn without the excess.
export const SHARED_NAME_STYLES_PER_RESOLUTION = 64;
// Reads per resolution besides one per drawn thing: the theme (user's styles and its field), the world's style, and
// the shared styles.
export const NAME_STYLE_FIXED_READS = 3 + 2 * SHARED_NAME_STYLES_PER_RESOLUTION;
export const FONT_BYTES_AT_MOST = 4 * 1024 * 1024;
export { IMAGE_BYTES_AT_MOST } from './name-style.ts';

export type ThingKind = 'entry' | 'world' | 'character' | 'persona' | 'bookmark' | 'tag' | 'group';

// `world` null: owned by the user, available in every world.
export type SharedNameStyleRef = { id: string; world: string | null };

export type SharedNameStyleItem = SharedNameStyleRef & { name: Data };

// `name` null: the referenced shared style is deleted or not available to the thing.
export type UsedNameStyle = SharedNameStyleRef & { name: Data | null; nameStyle: StoredNameStyle | null };

// `family`: the `font-family` value that selects the font. `face`: @font-face for uploaded fonts.
export type FontItem = { id: string; name: Data; uploaded: boolean; family: string; face: FontFace | null };

export type Level = { theme: true } | { thing: string } | { shared: SharedNameStyleRef };

// Levels a thing's style resolves through, least specific first: theme, its world's shared styles and the world (if it
// has one and isn't the world), the shared styles it uses, the thing. `by`: whether the world or the thing uses the
// shared style.
export type LevelItem =
    | { kind: 'theme'; level: { theme: true } }
    | { kind: 'world'; level: { thing: string }; name: Data }
    | { kind: 'shared'; level: { shared: SharedNameStyleRef }; name: Data | null; by: 'world' | 'thing' }
    | { kind: 'thing'; level: { thing: string } };

// A declaration in effect for a state (its layer over the ones below). `state`: layer it comes from. `level`: index
// into `levels` of the level that sets it.
export type EffectiveDeclaration = Declaration & { state: NameStyleState; level: number };

export type Placed<T> = { value: T; level: number };

export type Placement = {
    before: Placed<boolean> | null;
    after: Placed<boolean> | null;
    note: Placed<Data> | null;
};

// `own`: URL of the thing's own picture (null if it has none). `image`, `crop`: what the small picture shows instead,
// from the thing's own style.
export type SmallPicture = { own: string | null; image: string | null; crop: PictureCrop | null };

// Trigger mark as stored in the theme, and as resolved per state.
export type MarkView = { stored: StoredMark; effectiveMark: ResolvedMark };

export type ThemeView = { mark: MarkView; shared: SharedNameStyleItem[] };

export type NameStyleView =
    | {
          thing: string;
          kind: ThingKind;
          world: string | null;
          named: Named & { text: Data };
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
    'nameStyles.setDeclarations': v.object({
        level,
        state,
        set: v.pipe(v.array(declaration), v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST)),
        reset: v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST)),
    }),
    // `css` is the state's effective layer as edited. Each declaration is written to the level that already sets it,
    // new ones to `newAt`; properties in `replaces` missing from `css` are removed from the level that sets them.
    'nameStyles.writeCss': v.object({
        thing: thingId,
        state,
        css: v.pipe(v.string(), v.maxLength(CSS_LENGTH_AT_MOST)),
        replaces: v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(DECLARATIONS_PER_LAYER_AT_MOST)),
        newAt: level,
    }),
    // Per state: a value sets the field, null inherits it from the state below.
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
    // Copies `what` from level `from` to `to` (`newShared` creates the shared style in the same request). Moving to a
    // less specific level also removes it from `from`.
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
