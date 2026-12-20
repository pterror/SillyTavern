// The kit as app code sees it: what `@st/kit` resolves to for TypeScript. It names no DOM or renderer type, so app
// programs (`tsconfig.app.json`, no `dom` lib) check against it without compiling the kit's own sources; index.ts
// assigns each implementation to its declaration here, so the kit's program checks that they agree.

import type { Accessor } from 'solid-js';
import type { Text } from '@st/protocol/text';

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

export type IconName =
    | 'add'
    | 'back'
    | 'busy'
    | 'check'
    | 'clear'
    | 'close'
    | 'copy'
    | 'delete'
    | 'down'
    | 'edit'
    | 'error'
    | 'help'
    | 'info'
    | 'more'
    | 'ok'
    | 'refresh'
    | 'reset'
    | 'save'
    | 'search'
    | 'settings'
    | 'warning';

export type Syntax = 'plain' | 'prompt' | 'json' | 'css' | 'yaml' | 'grammar' | 'tokens';

export type Tone = 'normal' | 'primary' | 'danger';
export type StatusTone = 'info' | 'ok' | 'warning' | 'error' | 'busy';
export type SelectOption = { readonly value: string; readonly label: Text; readonly help?: Text | undefined };
export type PickerOption = { readonly id: string; readonly label: Text };
export type PickerSource = readonly PickerOption[] | (() => PromiseLike<readonly PickerOption[]>);
export type Stop = { readonly id: string; readonly label: Text };

type Children = { children?: Child };

export type GridProps = { of?: 'card' | 'thumbnail' | undefined; children?: Child };
export type SplitProps = { list: Child; detail?: Child; onBack?: (() => void) | undefined };
export type PageProps = { title: Text; actions?: Child; status?: Child; children?: Child };
export type SectionProps = {
    title: Text;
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
export type TextFieldProps = {
    label?: Text | undefined;
    kind?: 'text' | 'search' | 'secret' | undefined;
    value: string;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
};
export type NumberFieldProps = {
    label?: Text | undefined;
    value: number;
    min?: number | undefined;
    max?: number | undefined;
    step?: number | undefined;
    disabled?: boolean | undefined;
    onChange: OnChange<number>;
};
export type RangeFieldProps = {
    label?: Text | undefined;
    value: number;
    min: number;
    max: number;
    step: number;
    disabled?: boolean | undefined;
    onChange: OnChange<number>;
};
export type LevelRangeProps = {
    label?: Text | undefined;
    stops: readonly Stop[];
    value: readonly [string, string];
    disabled?: boolean | undefined;
    onChange: OnChange<readonly [string, string]>;
};
export type TextEditorProps = {
    label?: Text | undefined;
    value: string;
    syntax?: Syntax | undefined;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    validate?: ((typed: string) => Text | null) | undefined;
    onChange: OnChange<string>;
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
} & (
    | { multiple?: false | undefined; value: string | null; onChange: OnChange<string> }
    | { multiple: true; value: readonly string[]; onChange: OnChange<readonly string[]> }
);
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
    /** Draws a registered command instead: its label, icon and keys, and runs it. */
    command?: string | undefined;
};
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
};
export type HelpProps = { about: Text; text: Text };
export type NoteProps = { text: Text };
export type Fact = { readonly label: Text; readonly value: Child };
export type FactsProps = { facts: readonly Fact[] };
/** `at`: milliseconds since the epoch. */
export type RelativeTimeProps = { at: number };
export type BadgeProps = { text: Text; of?: string | undefined };
export type LinkProps = { label: Text; url: string };

export declare const Stack: (props: Children) => View;
export declare const Row: (props: Children) => View;
export declare const Push: (props: Children) => View;
export declare const Grid: (props: GridProps) => View;
export declare const Split: (props: SplitProps) => View;
export declare const Scroll: (props: Children) => View;
export declare const Page: (props: PageProps) => View;
export declare const Section: (props: SectionProps) => View;
export declare const Form: (props: FormProps) => View;

export declare const Field: (props: FieldProps) => View;
export declare const Switch: (props: SwitchProps) => View;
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
export declare const MenuButton: (props: MenuButtonProps) => View;
export declare const Status: (props: StatusProps) => View;
export declare const Help: (props: HelpProps) => View;
export declare const Note: (props: NoteProps) => View;
export declare const Facts: (props: FactsProps) => View;
export declare const RelativeTime: (props: RelativeTimeProps) => View;
export declare const Badge: (props: BadgeProps) => View;
export declare const Link: (props: LinkProps) => View;

/** Runs `callback` whenever the page is shown again (made visible, or the window focused), until the caller's owner ends. */
export declare const whenShown: (callback: () => void) => void;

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
