// The kit as app code sees it: what `@st/kit` resolves to for TypeScript. It names no DOM or renderer type, so app
// programs (`tsconfig.app.json`, no `dom` lib) check against it without compiling the kit's own sources; index.ts
// assigns each implementation to its declaration here, so the kit's program checks that they agree.

import type { Accessor } from 'solid-js';
import type { Avatar as Images } from '@st/protocol';
import type { Declaration, NameStyleState, PictureCrop as PictureCropValue } from '@st/protocol/name-styles';
import type { Data, Piece, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import type { Voice } from '@st/protocol/voice';

declare const VIEW_TYPE: unique symbol;
/** What a JSX expression is in app code: only kit components make one. */
export type View = { readonly [VIEW_TYPE]: true };
/** What app code may put on screen. */
export type Child = View | Text | readonly Child[] | null | undefined | false;

/**
 * Every control takes `value` and `onChange(next)`: a returned promise keeps the new value shown until it settles,
 * and reverts it with a visible "not saved" state if it rejects (interact's `change.wait`). A change the app neither
 * returns a promise for nor takes into `value` is refused.
 */
export type OnChange<T> = (next: T) => PromiseLike<unknown> | void;

/**
 * Where to open what a press opens (a row's chat, a page, a link), as every part that opens a thing reports it to its
 * `onOpen`: `here`, or `newTab` for the middle button or a press with Ctrl, Cmd or Shift held.
 */
export type Where = 'here' | 'newTab';

export type IconName =
    | 'add'
    | 'back'
    | 'backgrounds'
    | 'bookmark'
    | 'bookmark-empty'
    | 'branch'
    | 'busy'
    | 'character'
    | 'characters'
    | 'chat'
    | 'check'
    | 'clear'
    | 'close'
    | 'connection'
    | 'copy'
    | 'crop'
    | 'delete'
    | 'down'
    | 'drag'
    | 'earlier'
    | 'edit'
    | 'error'
    | 'favorite'
    | 'formatting'
    | 'help'
    | 'history'
    | 'image'
    | 'keys'
    | 'info'
    | 'later'
    | 'layout'
    | 'look'
    | 'menu'
    | 'more'
    | 'next'
    | 'no-picture'
    | 'ok'
    | 'page'
    | 'personal'
    | 'personas'
    | 'pin'
    | 'presets'
    | 'previous'
    | 'prompts'
    | 'public'
    | 'redo'
    | 'refresh'
    | 'reset'
    | 'response'
    | 'save'
    | 'search'
    | 'send'
    | 'settings'
    | 'start'
    | 'stats'
    | 'stop'
    | 'styles'
    | 'tags'
    | 'undo'
    | 'warning'
    | 'world'
    | 'worlds';

export type Syntax = 'plain' | 'prompt' | 'json' | 'css' | 'yaml' | 'grammar' | 'tokens';

export type Tone = 'normal' | 'primary' | 'danger';
export type StatusTone = 'info' | 'ok' | 'warning' | 'error' | 'busy';
/** `sample`: what choosing it does, shown (a name in a state, a motion), drawn in the list before the label. */
/** `group`: the heading it is listed under; options of one group are given together. */
export type SelectOption = {
    readonly value: string;
    readonly label: Text;
    readonly help?: Text | undefined;
    readonly sample?: Child;
    readonly group?: Text | undefined;
};
/**
 * `look`: the thing whose name style draws the label (a tag's, a character's). `group`: the heading it is listed
 * under; options of one group are given together.
 */
export type PickerOption = {
    readonly id: string;
    readonly label: Text;
    readonly look?: string | undefined;
    readonly group?: Text | undefined;
};
/**
 * The options: given, loaded once, or searched: `search` is asked for the options matching each query (the server
 * filters them), the latest answer shown.
 */
export type PickerSource =
    | readonly PickerOption[]
    | (() => PromiseLike<readonly PickerOption[]>)
    | { readonly search: (query: string) => PromiseLike<readonly PickerOption[]> };
export type Stop = { readonly id: string; readonly label: Text };

type Children = { children?: Child };

export type GridProps = { of?: 'card' | 'thumbnail' | undefined; children?: Child };
export type SplitProps = {
    list: Child;
    detail?: Child;
    /** The pane a narrow container shows; by default the detail while there is one. */
    narrow?: 'list' | 'detail' | undefined;
    /** In a narrow container showing the detail, a button that calls this; labeled `backLabel` (default "Back"). */
    onBack?: (() => void) | undefined;
    backLabel?: Text | undefined;
};
/** `resetOn`: when it changes, the region scrolls back to its top. */
export type ScrollProps = { resetOn?: unknown; children?: Child };
/** Where a kit part takes focus when asked, from `focusable()`: given to the part's `focus` prop. */
export type Focusable = { readonly focus: () => void };
declare const REFERENCE: unique symbol;
/**
 * One kit part named to another, from `reference()`: given as `id` to the part named and to the other's prop that
 * names it (a disclosure's `controls`), so app code never writes an id.
 */
export type Reference = { readonly [REFERENCE]: true };
export type PageProps = { title: Text; actions?: Child; status?: Child; children?: Child };
export type SectionProps = {
    title: Text;
    /** Names the section to another part (a disclosure showing it). */
    id?: Reference | undefined;
    /** Focusing it focuses the heading and scrolls the section into view. */
    focus?: Focusable | undefined;
    collapsible?: boolean | undefined;
    open?: boolean | undefined;
    onOpenChange?: ((open: boolean) => void) | undefined;
    children?: Child;
};
export type FormProps = {
    submitLabel: Text;
    onSubmit: () => PromiseLike<unknown> | void;
    actions?: Child;
    children?: Child;
};

export type FieldProps = {
    label: Text;
    /** The setting it edits, as `data-setting`: a stable identity for tests. */
    setting?: string | undefined;
    /** What its value is of, as `data-of`, for the app's stylesheet to mark. */
    of?: string | undefined;
    /** Scrolled to and its control focused, once for each new object. */
    reveal?: object | null | undefined;
    unit?: Text | undefined;
    help?: Text | undefined;
    error?: Text | undefined;
    adornments?: Child;
    /** Under the field: `Link`s. */
    links?: Child;
    children: Child;
};
export type SwitchProps = {
    label?: Text | undefined;
    value: boolean;
    disabled?: boolean | undefined;
    onChange: OnChange<boolean>;
};
export type CheckboxProps = {
    label: Text;
    value: boolean;
    disabled?: boolean | undefined;
    onChange: OnChange<boolean>;
};
/**
 * `onConfirm`: Enter in the field, once what it holds is committed (a search's "go to the first match").
 * `onType`: for a field in an `Edit`: told each edit, and `value` is what is typed; nothing is committed. `placeholder`:
 * of a `search` it defaults to the label.
 */
export type TextFieldProps = {
    label?: Text | undefined;
    kind?: 'text' | 'search' | 'secret' | undefined;
    focus?: Focusable | undefined;
    value: string;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
    onConfirm?: (() => void) | undefined;
    onType?: ((typed: string) => void) | undefined;
};
/**
 * `onConfirm`: Enter in the field, once the number typed is committed. `fits`: only as wide as `max` needs, for a number
 * among buttons.
 */
export type NumberFieldProps = {
    fits?: boolean | undefined;
    label?: Text | undefined;
    value: number;
    min?: number | undefined;
    max?: number | undefined;
    step?: number | undefined;
    disabled?: boolean | undefined;
    onChange: OnChange<number>;
    onConfirm?: (() => void) | undefined;
};
export type RangeFieldProps = {
    label?: Text | undefined;
    value: number;
    min: number;
    max: number;
    step: number;
    disabled?: boolean | undefined;
    onChange: OnChange<number>;
    /**
     * While the slider moves, each value it moves through, for the app to show what it would do; null once it is let
     * go, just before `onChange` is given the value.
     */
    onPreview?: ((value: number | null) => void) | undefined;
};
export type LevelRangeProps = {
    label?: Text | undefined;
    stops: readonly Stop[];
    value: readonly [string, string];
    disabled?: boolean | undefined;
    onChange: OnChange<readonly [string, string]>;
};
/** `onType`: as a TextField's; what `validate` refuses is told too. */
export type TextEditorProps = {
    label?: Text | undefined;
    value: string;
    syntax?: Syntax | undefined;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    focus?: Focusable | undefined;
    validate?: ((typed: string) => Text | null) | undefined;
    onChange: OnChange<string>;
    onType?: ((typed: string) => void) | undefined;
};
export type SelectProps = {
    label?: Text | undefined;
    value: string;
    options: readonly SelectOption[];
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
};
export type PickerProps = {
    label?: Text | undefined;
    options: PickerSource;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    /**
     * Given, what is typed is offered as an option of its own ("Use “…”") unless an option is labeled exactly that;
     * choosing it calls this with the trimmed text instead of `onChange`.
     */
    onTyped?: ((typed: string) => PromiseLike<unknown> | void) | undefined;
    /** With `multiple`: a menu on a chosen option's chip, its icon showing what the menu changes about it. */
    chipMenu?: ((id: string) => ChipMenu | undefined) | undefined;
} & (
    | { multiple?: false | undefined; value: string | null; onChange: OnChange<string> }
    | { multiple: true; value: readonly string[]; onChange: OnChange<readonly string[]> }
);
export type ChipMenu = { readonly icon: IconName; readonly label: Text; readonly items: readonly MenuAction[] };
export type ChipsFieldProps = {
    label?: Text | undefined;
    value: readonly string[];
    disabled?: boolean | undefined;
    onChange: OnChange<readonly string[]>;
};
export type ColorFieldProps = {
    label?: Text | undefined;
    value: string;
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
    /**
     * While a slider moves, each color it moves through, for the app to show what it would do; null once it is let go,
     * just before `onChange` is given the color.
     */
    onPreview?: ((value: string | null) => void) | undefined;
};

export type ButtonProps = {
    /** Always given: an icon-only button's accessible name and tooltip. */
    label?: Text | undefined;
    icon?: IconName | undefined;
    iconOnly?: boolean | undefined;
    tone?: Tone | undefined;
    disabled?: boolean | undefined;
    /** While its promise runs the button is busy and ignores presses; a rejection shows as a note at the button. */
    onPress?: (() => PromiseLike<unknown> | void) | undefined;
    /** In place of `onPress`, for a button that opens a thing: where to open it (`Where`); busy as `onPress`. */
    onOpen?: ((where: Where) => PromiseLike<unknown> | void) | undefined;
    /** Draws a registered command: its label, icon and keys, and runs it unless `onPress` or `onOpen` is given. */
    command?: string | undefined;
    /** The thing whose name style draws the label (a name the button opens). */
    look?: string | undefined;
};
/** A pressed or unpressed tool: `value` is whether it is pressed, and a press asks `onChange` for the other. */
export type ToggleButtonProps = {
    /** Always given: an icon-only button's accessible name and tooltip. */
    label: Text;
    icon?: IconName | undefined;
    iconOnly?: boolean | undefined;
    disabled?: boolean | undefined;
    value: boolean;
    onChange: OnChange<boolean>;
};
/**
 * A tool in a `Toolbar`: an action (`onPress`), or, with `pressed`, a pressed or unpressed tool whose press asks
 * `onChange` for the other state. `sample`: drawn in the tool in place of its icon and label (what the tool does,
 * shown); the label still names it, and shows as its tooltip. `expanded`: the action shows or hides a panel, open
 * when true (a disclosure), the part given `id={controls}` (a `Section`). `description`: the tool's state where it
 * isn't pressed or expanded (whether the effect a disclosure's panel edits is on), announced as its description.
 */
export type ToolbarItem = {
    readonly id: string;
    readonly label: Text;
    readonly icon?: IconName | undefined;
    readonly iconOnly?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly sample?: Child;
    readonly description?: Text | undefined;
} & (
    | {
          readonly pressed?: undefined;
          readonly expanded?: boolean | undefined;
          readonly controls?: Reference | undefined;
          readonly onPress: () => PromiseLike<unknown> | void;
          readonly onChange?: undefined;
      }
    | { readonly pressed: boolean; readonly onChange: OnChange<boolean> }
);
/** Tools that don't fit its width go, in order, into the menu of a "More" menu button at its end. */
export type ToolbarProps = { label: Text; items: readonly ToolbarItem[] };
/** A menu item: an action of its own, or a registered command (its label, icon and keys, run when chosen). */
export type MenuAction =
    | {
          readonly label: Text;
          readonly icon?: IconName | undefined;
          readonly tone?: Tone | undefined;
          readonly disabled?: boolean | undefined;
          readonly onPress: () => PromiseLike<unknown> | void;
      }
    | { readonly command: string };
export type MenuButtonProps = {
    /** Always given: the button's accessible name, and its tooltip when icon-only. */
    label: Text;
    icon?: IconName | undefined;
    iconOnly?: boolean | undefined;
    disabled?: boolean | undefined;
    /** While a chosen item's promise runs the button is busy and opens no menu; a rejection shows as a note at it. */
    items: readonly MenuAction[];
};
export type StatusProps = {
    tone: StatusTone;
    text: Text;
    action?: { label: Text; onPress: () => PromiseLike<unknown> | void } | undefined;
    /** For what is only offered for a while: called 30 s after it was drawn, not while the pointer or focus is on it. */
    onExpire?: (() => void) | undefined;
};
export type HelpProps = { about: Text; text: Text };
export type NoteProps = { text: Text };
export type Fact = { readonly label: Text; readonly value: Child };
/** A binding as its parts, each drawn as a key: `[['Ctrl', 'K'], ['Alt', 'Up']]`. */
export type ShortcutProps = { bindings: readonly (readonly string[])[] };
/**
 * `look`: the thing whose name style draws the title. `badges`: short labels after it. `group`: the heading it is
 * listed under; items of one group are given together.
 */
export type ItemProps = {
    readonly title: Text;
    readonly group?: Text | undefined;
    readonly look?: string | undefined;
    readonly badges?: readonly Text[] | undefined;
    readonly meta?: Text | undefined;
};
/** Where an item moved: next to the item it is now before or after. */
export type Placement = { readonly before: string } | { readonly after: string };
export type CollectionProps = {
    label: Text;
    items: readonly string[];
    item: (id: string) => ItemProps;
    /** The one item selected, if any; choosing one calls `onSelect`. */
    selected?: string | null | undefined;
    onSelect?: ((id: string) => void) | undefined;
    /** Given, the items can be reordered; the new order shows while its promise runs and goes back if it rejects. */
    onReorder?: ((id: string, placement: Placement) => PromiseLike<unknown> | void) | undefined;
    /** Called when the last item comes into view, for the app to load more. */
    onLoadMore?: (() => void) | undefined;
};
/** `picture`: the URL of the item's picture, or of a video drawn at its first frame (`video`). */
export type PictureItem = {
    readonly title: Text;
    readonly picture: string | null;
    readonly video?: boolean | undefined;
};
/**
 * Pictures in rows as wide as the `--st-thumbnail` token, only the rows near the view drawn. `current`: the item in
 * use (the background shown), marked current. `onOpen`: the page's primary action on an item (apply it, use it, open
 * it), run by a press or Enter while nothing is picked, with where to open it (`Where`; with `bulk`, Ctrl, Cmd and
 * Shift pick, so only the middle button asks for a new tab); while its promise runs the item shows current, and a
 * rejection shows as a note at the grid. `actions`: given, each item has an actions cell after it opening a menu of them.
 * `header`: the row drawn above the grid.
 *
 * `bulk`: given, items can be picked, as photo apps do: by an item's corner tick, Space, Ctrl or Shift with a press,
 * or a long press on touch; while any is picked a press or Space picks or unpicks, Shift with a press or the arrows
 * picks the run to there, Ctrl+A picks all, and Escape clears. A bar of "N selected", `bulk`'s actions for the items
 * picked and Clear replaces `header` meanwhile; an action that settles clears the picks.
 */
export type PictureGridProps = {
    label: Text;
    items: readonly string[];
    item: (id: string) => PictureItem;
    current?: string | null | undefined;
    onOpen?: ((id: string, where: Where) => PromiseLike<unknown> | void) | undefined;
    actions?: ((id: string) => readonly MenuAction[]) | undefined;
    header?: Child;
    bulk?: ((picked: readonly string[]) => readonly MenuAction[]) | undefined;
};
/**
 * A row of a `TreeGrid`: `title` names it; `picture` (an `Avatar`) before it, `meta` (a `DateTime`) at its end, and
 * `text` a line under it, clamped. `current`: marked as what is shown now. `children`: given, the row is a branch of
 * those rows (as loaded so far), shown while it is expanded. `onSeen` runs when the row comes into view, and again when
 * the rows change while it is.
 */
export type TreeRow = {
    readonly title: Text;
    readonly picture?: Child;
    readonly meta?: Child;
    readonly text?: Text | undefined;
    readonly current?: boolean | undefined;
    readonly children?: readonly string[] | undefined;
    readonly onSeen?: (() => void) | undefined;
};
/**
 * Rows in a tree, each a row of cells (interact's treegrid), only those near the view drawn. A press or Enter on a
 * row runs `onOpen`, with where to open it (`Where`); Right and Left expand and collapse a branch, asking `onExpand`,
 * and `expanded` is the branches shown open. `actions`: given, each row has an actions cell after it opening a menu of
 * them. A promise from `onOpen`, `onExpand` or an action makes the grid busy, a rejection shown as a note at it.
 * `onLoadMore` is called when the last top-level row comes into view.
 */
export type TreeGridProps = {
    label: Text;
    rows: readonly string[];
    row: (id: string) => TreeRow;
    expanded?: readonly string[] | undefined;
    onExpand?: ((id: string, open: boolean) => PromiseLike<unknown> | void) | undefined;
    onOpen: (id: string, where: Where) => PromiseLike<unknown> | void;
    actions?: ((id: string) => readonly MenuAction[]) | undefined;
    onLoadMore?: (() => void) | undefined;
};
/**
 * Articles read in turn (the APG feed: a chat's messages, a message's swipes), each named by its `title` and holding
 * `article`, its content and its own controls. Page Down and Page Up move to the next article and the one before.
 * `start`: the article focused first and scrolled into view as the feed opens. Only those near the view are drawn,
 * and what is in view stays in place as articles above it are measured; `whole` draws all of them instead.
 */
export type FeedProps = {
    label: Text;
    items: readonly string[];
    title: (id: string) => Child;
    article: (id: string) => Child;
    start?: string | null | undefined;
    /**
     * Every article is in the document and stays there, laid out by the browser, so its own find reaches each one
     * and none changes size as it comes into view. Those at the view are drawn first and the rest in slices, the view
     * staying where it is. Set as the feed is drawn; `items` is a new list whenever it changes.
     */
    whole?: boolean | undefined;
    /**
     * Scrolled into view, without focus, each time a new object is given (so one article can be revealed again); one
     * in view already stays where it is.
     * `end`: the feed's end, where a feed that `follows` then stays.
     */
    reveal?: { readonly id: string } | { readonly end: true } | null | undefined;
    /**
     * Opens at its end and stays there as it grows, until scrolled away from it; it fills the room its stack leaves in
     * a page tab, whatever else is in the stack keeping its own height.
     */
    follows?: boolean | undefined;
    /**
     * An article that keeps its place meanwhile: articles that come after it don't take a feed that `follows` to its end.
     * For a feed drawn `whole`.
     */
    stays?: string | null | undefined;
    /** Told the article focus came into, and null as it leaves them. */
    onFocused?: ((id: string | null) => void) | undefined;
    /**
     * Reordering by a drag on a handle in each title that `can` allows, dropped before or after an article `onto`
     * allows; a pointer's way only, so the app gives keyboard moves among an article's own controls.
     */
    reorder?: FeedReorder | undefined;
    /** A strip beside the feed marking these articles at their places in the order; `current` marks apart. */
    marks?: readonly FeedMark[] | undefined;
    /** Attributes an article has, `class` among them, by which the user's custom CSS finds it (as `CssName`). */
    cssAttributes?: ((id: string) => Readonly<Record<string, string>>) | undefined;
};
export type FeedReorder = {
    can: (id: string) => boolean;
    onto: (id: string, target: string) => boolean;
    move: (id: string, placement: Placement) => PromiseLike<unknown> | void;
};
export type FeedMark = { readonly id: string; readonly current?: boolean | undefined };
/**
 * One of several views at a time, by id: `view` draws one. Once shown, a view stays drawn while another is shown,
 * hidden, so it keeps its state (unsaved text, a caret); it goes once its id leaves `views`.
 */
export type DeckProps = { shown: string | null; views: readonly string[]; view: (id: string) => Child };
/**
 * A tab: `label` names it; `icon`, or `picture` (an `Avatar`) in its place, is drawn before the label. `pinned`: marked
 * pinned. `tentative`: a tab the next plain open replaces (a preview tab), drawn in italics. `empty`: its view holds
 * nothing yet, drawn dimmed.
 */
/** Where a menu opens: by the edges of what it is for, or of the point pressed. */
export type MenuPlace = {
    readonly getBoundingClientRect: () => {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
    };
};
export type TabItem = {
    readonly id: string;
    readonly label: Text;
    readonly icon?: IconName | undefined;
    readonly picture?: Child;
    readonly pinned?: boolean | undefined;
    readonly tentative?: boolean | undefined;
    readonly empty?: boolean | undefined;
};
/**
 * Peer views in one place. `panel` draws a tab's view; once shown, a view stays drawn while another tab is chosen,
 * hidden, so it keeps its state (a caret, a scroll position). `body`, in place of `panel`: one view under every tab
 * (a window's tabs over what the tab shown shows, which the app draws). `manual`: a tab is chosen only when activated
 * (Enter, Space, a press), not as focus lands on it.
 *
 * `onClose`: given, tabs close by Delete, by their close control and by the middle button, the app removing them.
 * `onReorder`: given, tabs move by Ctrl+Shift with Page Up, Page Down, Home or End, and by a drag, held until its
 * promise settles. `onMenu`: opens a tab's menu, `at` where a right press was, or at the tab for Shift+F10 or the
 * context-menu key. `onKeep`: a double press on a tab. `end`: drawn after the tabs (a "New tab" button). With the user's icons-only setting
 * (`Kit.iconsOnly`) each tab shows its icon or picture alone, its label as its tooltip. `focused`: the tabs input goes
 * to among several (a window's groups); the chosen tab is drawn as the window's current one.
 */
export type TabsProps = {
    label: Text;
    tabs: readonly TabItem[];
    selected: string | null;
    onSelect: (id: string) => void;
    panel?: ((id: string) => Child) | undefined;
    body?: Child;
    manual?: boolean | undefined;
    onClose?: ((id: string) => PromiseLike<unknown> | void) | undefined;
    onReorder?: ((id: string, placement: Placement) => PromiseLike<unknown> | void) | undefined;
    onMenu?: ((id: string, at: MenuPlace) => void) | undefined;
    onKeep?: ((id: string) => void) | undefined;
    end?: Child;
    focused?: boolean | undefined;
};
/**
 * `actions`: `Button`s, the dialog's answers; Escape or a press outside calls `onClose`. A dialog over another (a
 * confirmation) is drawn in the other's `children` or `actions`, never beside it.
 */
export type DialogProps = { title: Text; onClose: () => void; actions?: Child; children?: Child };
declare const ANCHOR: unique symbol;
/** A place on the page a popover is drawn against, which old code holds: from `@st/kit/host`'s `anchorOf`. */
export type Anchor = { readonly [ANCHOR]: true };
/**
 * `anchor`: where it is drawn against (centered without one; a bottom sheet in a narrow window). Escape, its close
 * button or a press outside calls `onClose`; the app stops drawing it to close it.
 */
export type PopoverProps = { title: Text; anchor?: Anchor | undefined; onClose: () => void; children?: Child };
/**
 * `cssName`: a class name by which the user's custom CSS finds it, so it must stay as it is. The app's own styles are
 * the kit's, not made by it.
 */
export type CssName = { cssName?: string | undefined };
/** `thing`: whose name style draws it. `onOpen`: the name is a link opening what it names. */
export type NameProps = CssName & { name: Data; thing: string; onOpen?: ((where: Where) => void) | undefined };
/**
 * A name in the name style of `thing` as it looks in `state` (default `rest`). `declarations`: CSS drawn over the style,
 * a change being previewed. `picture`: the URL of the picture shown beside the name where the style shows one.
 * `still`: its motion stopped, as the user's reduced-motion setting shows it. `onOpen`: the name is a link opening what
 * it names (`Where`), as a name in chat is when it names a linked entry.
 */
export type NameSampleProps = {
    name: Data;
    thing: string;
    state?: NameStyleState | undefined;
    declarations?: readonly Declaration[] | undefined;
    picture?: string | null | undefined;
    still?: boolean | undefined;
    onOpen?: ((where: Where) => void) | undefined;
};
/**
 * `children` (words, a name) as chat draws a matched key: in the key highlight, as the user styles it. With `onPress`,
 * a button, as a mark in chat is; `expanded`: it shows or hides a panel, open when true (a disclosure), the part given
 * `id={controls}`.
 */
export type KeyHighlightProps = {
    children?: Child;
    onPress?: (() => void) | undefined;
    expanded?: boolean | undefined;
    controls?: Reference | undefined;
};
/** A card as the character list draws one. `picture`: its URL. `title`: a name in its look, or a Text. */
export type CardProps = { picture: string | null; title: Child; meta?: Text | undefined };
/** `declarations`: CSS the text is drawn in (a tool's effect, a font). */
export type StyleSampleProps = { text: Text; declarations: readonly Declaration[] };
/** `image`: the picture's URL. `value`: the part shown, in fractions of the picture's width and height. */
export type PictureCropProps = {
    label?: Text | undefined;
    image: string;
    value: PictureCropValue;
    disabled?: boolean | undefined;
    onChange: OnChange<PictureCropValue>;
};
/**
 * `image`: the picture's URL, drawn whole. `ratio`: of the part's width to its height. `value`: the part to show, in the
 * picture's pixels; null: the largest of that shape in its middle. `onChange` is called while it is dragged, too.
 */
export type ShapedCropProps = {
    label?: Text | undefined;
    image: string;
    ratio: number;
    value: PictureCropValue | null;
    onChange: (value: PictureCropValue) => void;
};
declare const MARKDOWN: unique symbol;
/**
 * Markdown written in code, from `markdown`: its static parts are markdown; its holes are words in it, a Text
 * translated, Data as it is, a number by the locale, each escaped so it reads as text, not markup.
 */
export type Markdown = { readonly [MARKDOWN]: true };
/** A marked span of a text (a search match): `from` and `to` are offsets in it, in UTF-16 code units. */
export type TextMark = { readonly from: number; readonly to: number };
/**
 * `source`: markdown, drawn as chat draws a message: user content (Data), or markdown written in code. `voice`: whose
 * text it is, as the root's reader reads it (the speaker, its macro values); none: a message with no speaker. `marks`:
 * spans of `source` shown marked.
 */
/**
 * `onPress`: a press on the text, not on a link or control drawn in it, nor one ending a selection; `at` is the offset
 * in the source it was at (to start editing there).
 */
export type UserTextProps = CssName & {
    source: Data | Markdown;
    voice?: Voice | undefined;
    marks?: readonly TextMark[] | undefined;
    onPress?: ((at: number) => void) | undefined;
};
/** One replacement in a text: `from` and `to` are offsets in the text it applies to, `deleted` what it removed. */
export type TextChange = {
    readonly from: number;
    readonly to: number;
    readonly insert: string;
    readonly deleted: string;
};
/** A shared document's text, and the id of the newest of the editor's own edits that it includes. */
export type DocumentText = { readonly text: string; readonly includes: string | undefined };
/**
 * What the editor drawn on a document holds: its edits that the document's text doesn't include yet (with that text
 * as their base), the text it shows, and the id of its newest edit.
 */
export type DocumentEdits = {
    readonly unincluded: () => { readonly text: string; readonly changes: readonly TextChange[] };
    readonly shown: () => string;
    readonly latest: () => string | undefined;
};
/**
 * A text saved as it is typed, which others may change meanwhile. The editor shows `read()` and rebases its own edits
 * onto it when `watch` tells of a change; it is `attach`ed while drawn, and calls `edited` after each edit, for the
 * document to save what `DocumentEdits` holds. `undo` and `redo` are the document's (kept by the server), left out where only the editor has a history; the
 * editor's own keys for them call these. `failure`: why the newest edits weren't saved, shown at the editor.
 */
export type TextDocument = {
    readonly read: () => DocumentText;
    readonly watch: (listener: () => void) => () => void;
    readonly attach: (editor: DocumentEdits) => void;
    readonly detach: () => void;
    readonly edited: () => void;
    readonly undo?: (() => void) | undefined;
    readonly redo?: (() => void) | undefined;
    readonly failure?: Accessor<Text | null> | undefined;
};
/**
 * User text edited as chat edits a message, by the root's editor. `voice`: whose text it is, for its macros. `find`:
 * offers find and replace (long texts). `at`: focused as it is drawn, the caret at this offset in the text. `grows`:
 * one line at first, growing with its text up to 30% of the screen (a short text added to a list); otherwise at least
 * six lines.
 */
export type UserTextEditorProps = {
    at?: number | undefined;
    label: Text;
    placeholder?: Text | undefined;
    document: TextDocument;
    voice?: Voice | undefined;
    find?: boolean | undefined;
    grows?: boolean | undefined;
    focus?: Focusable | undefined;
    /**
     * The editor is of the `UserText` right before it, in its place: that text is read until the editor is drawn, which
     * can take a while the first time, and unseen from then on. So the place is never empty, and what follows it never
     * moves up and back.
     */
    replaces?: boolean | undefined;
};
/**
 * The editing of one text, from `begin` until it is canceled or done. `left`: the user went on elsewhere in the page,
 * which keeps what was typed as `done` does, but there is no control to show a failure at. `pressed` settles once the press
 * that did it is over: what moves before then would move from under the pointer.
 */
export type TextEdit = {
    readonly isOpen: Accessor<boolean>;
    readonly begin: () => void;
    readonly cancel: (how: EditEnd) => PromiseLike<unknown> | void;
    readonly done: (how: EditEnd) => PromiseLike<unknown> | void;
    readonly left: (pressed: PromiseLike<void>) => void;
};
/** `byKey`: by a key in the text rather than its button. */
export type EditEnd = { readonly byKey: boolean };
/**
 * Text being edited, with its Cancel and Done, whose room is kept while it isn't. Focus coming into the text begins the
 * edit. `line`: a text of one line, which Enter is done with too; its buttons are beside it.
 *
 * `row`: for a text with a row of controls under it while it is read (a message), these controls. The row is where it
 * was and as tall while the text is edited, so that nothing moves as an edit begins or ends: Done and Cancel take the
 * controls' place, as icons, with `rowMore` after them; `rowEnd`, at the row's end, keeps its room, unseen. Given
 * `row` (empty for none yet), the Edit takes no room of its own: its children are laid out as they would be without it.
 */
export type EditProps = Children & {
    of: TextEdit;
    line?: boolean | undefined;
    row?: Child;
    rowMore?: Child;
    rowEnd?: Child;
    /** `rowEnd` is seen and used while the text is edited too: for a text that is only ever edited. */
    rowEndStays?: boolean | undefined;
};
/**
 * Which undoable part holds focus, from `undoScopes()`: the part of the innermost `UndoScope` given it as `of` that
 * focus is in, else null. A page's Undo and Redo act on it, as a text field's own undo acts on that field.
 */
export type UndoScopes<P> = { readonly focused: Accessor<P | null> };
/** A region, or one control, belonging to the undoable `part`; it draws no box of its own. */
export type UndoScopeProps<P> = {
    of: UndoScopes<P>;
    part: P;
    children?: Child;
};
/**
 * A character's or group's picture, drawn by the root as the character list draws it; `animated`: the user's setting.
 * With `onPress`, a button.
 */
export type AvatarProps = CssName & { label: Text; of: Images; animated: boolean; onPress?: (() => void) | undefined };
export type FactsProps = { facts: readonly Fact[] };
/** `at`: milliseconds since the epoch. */
export type RelativeTimeProps = { at: number };
/** `at`: milliseconds since the epoch. */
export type DateTimeProps = { at: number };
/** `press`: what a press does, `at` being the badge, to open something against; `label`: its accessible name and tooltip. */
export type BadgeProps = CssName & {
    text: Text;
    of?: string | undefined;
    icon?: IconName | undefined;
    press?: { readonly label: Text; readonly onPress: (at: Anchor) => void } | undefined;
};
export type LinkProps = { label: Text; url: string };
/** `url`: loaded as it is drawn; what other sites hold is given only once the user asked for it, until then a `Link`. */
export type MediaProps = { kind: 'image' | 'video' | 'audio'; url: string; label: Text; small?: boolean | undefined };

export declare const Stack: (props: Children) => View;
/**
 * `quiet`: in a Feed's article, seen only while the article is pointed at, tapped or has focus. It keeps its room, so
 * nothing moves, and stays in the tab order.
 */
export type RowProps = Children & { quiet?: boolean | undefined };
export declare const Row: (props: RowProps) => View;
/** Children as one run of text, wrapping as words do: a sentence holding names. */
export declare const Inline: (props: Children) => View;
export declare const Push: (props: Children) => View;
export declare const Grid: (props: GridProps) => View;
export declare const Split: (props: SplitProps) => View;
export declare const Scroll: (props: ScrollProps) => View;
export declare const Page: (props: PageProps) => View;
export declare const Section: (props: SectionProps) => View;
export declare const Form: (props: FormProps) => View;

export declare const Field: (props: FieldProps) => View;
export declare const Switch: (props: SwitchProps) => View;
export declare const Checkbox: (props: CheckboxProps) => View;
export declare const TextField: (props: TextFieldProps) => View;
export declare const NumberField: (props: NumberFieldProps) => View;
export declare const RangeField: (props: RangeFieldProps) => View;
export declare const LevelRange: (props: LevelRangeProps) => View;
export declare const TextEditor: (props: TextEditorProps) => View;
export declare const Select: (props: SelectProps) => View;
export declare const Picker: (props: PickerProps) => View;
export declare const ChipsField: (props: ChipsFieldProps) => View;
export declare const ColorField: (props: ColorFieldProps) => View;

export declare const Button: (props: ButtonProps) => View;
export declare const ToggleButton: (props: ToggleButtonProps) => View;
export declare const Toolbar: (props: ToolbarProps) => View;
export declare const MenuButton: (props: MenuButtonProps) => View;
export declare const Status: (props: StatusProps) => View;
export declare const Help: (props: HelpProps) => View;
export declare const Note: (props: NoteProps) => View;
export declare const Facts: (props: FactsProps) => View;
export declare const Shortcut: (props: ShortcutProps) => View;
export declare const Collection: (props: CollectionProps) => View;
export declare const PictureGrid: (props: PictureGridProps) => View;
export declare const TreeGrid: (props: TreeGridProps) => View;
export declare const Feed: (props: FeedProps) => View;
export declare const Deck: (props: DeckProps) => View;
export declare const Tabs: (props: TabsProps) => View;
export declare const Dialog: (props: DialogProps) => View;
export declare const Popover: (props: PopoverProps) => View;
export declare const Name: (props: NameProps) => View;
export declare const NameSample: (props: NameSampleProps) => View;
export declare const StyleSample: (props: StyleSampleProps) => View;
export declare const KeyHighlight: (props: KeyHighlightProps) => View;
export declare const Card: (props: CardProps) => View;
export declare const PictureCrop: (props: PictureCropProps) => View;
export declare const ShapedCrop: (props: ShapedCropProps) => View;
export declare const UserText: (props: UserTextProps) => View;
export declare const UserTextEditor: (props: UserTextEditorProps) => View;
export declare const Avatar: (props: AvatarProps) => View;
export declare const markdown: (strings: TemplateStringsArray, ...holes: readonly (Text | Data | number)[]) => Markdown;
/**
 * `child` as a hole of a Text, so a sentence drawing names or marks stays one translatable message:
 * `` text`Then we go to ${piece(<Name …/>)}.` ``. Drawn where its hole is; a Text made a string leaves it out.
 */
export declare const piece: (child: Child) => Piece;
/** A handle a kit part's `focus` prop takes, to focus the part later (a command's action, a choice elsewhere). */
export declare const focusable: () => Focusable;
export declare const reference: () => Reference;
export declare const undoScopes: <P>() => UndoScopes<P>;
export declare const Edit: (props: EditProps) => View;
export declare const UndoScope: <P>(props: UndoScopeProps<P>) => View;
/**
 * Whether `query` (trimmed, ignoring case) is in the texts as the locale words them; empty matches everything. App
 * code never holds a translated string, so searching words on screen goes through this.
 */
export declare const useTextMatch: () => (query: string, ...texts: readonly (Text | Data)[]) => boolean;
export declare const RelativeTime: (props: RelativeTimeProps) => View;
export declare const DateTime: (props: DateTimeProps) => View;
export declare const Badge: (props: BadgeProps) => View;
export declare const Link: (props: LinkProps) => View;
export declare const Media: (props: MediaProps) => View;

/** A file the person chose: its name, and its contents read as text; `AppClient.send` sends it with an action. */
export type ChosenFile = Upload & { readonly text: () => PromiseLike<string> };
/** Saves `contents` as a file named `name` (the browser's download), of media type `type`. */
export declare const download: (name: string, contents: string, type: string) => void;
/**
 * Asks the person for files (the browser's file chooser), of the types `accept` names (as an input's `accept`).
 * Resolves to those chosen; none if they cancel.
 */
export declare const chooseFiles: (options: {
    readonly accept: string;
    readonly multiple?: boolean;
}) => Promise<readonly ChosenFile[]>;

/** Runs `callback` whenever the page is shown again (made visible, or the window focused), until the caller's owner ends. */
export declare const whenShown: (callback: () => void) => void;

/**
 * Whether the controls drawn here can be seen by now. A feed with `whole` shows the controls of an article only while
 * the pointer or focus is on it, and says so for each; everywhere else everything is seen. What a control shows of
 * something that changes for all articles at once need only follow it while seen; a press must ask again.
 */
export declare const useSeen: () => () => boolean;

/** Solid's own control flow, typed for app code; the kit draws what they return. */
export declare const Show: <T>(props: {
    when: T | undefined | null | false;
    fallback?: Child;
    children: Child | ((item: Accessor<NonNullable<T>>) => Child);
}) => View;
export declare const For: <T>(props: {
    each: readonly T[] | undefined | null | false;
    fallback?: Child;
    children: (item: T, index: Accessor<number>) => Child;
}) => View;
