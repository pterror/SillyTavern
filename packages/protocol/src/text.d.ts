declare const TEXT: unique symbol;
declare const DATA: unique symbol;
declare const PIECE: unique symbol;

/** On-screen text: only the `text` tag makes one, so its static parts are a literal in source. */
export type Text = { readonly [TEXT]: true };

/** User content (names, chat text): marked where the server's data is defined, never by page code. */
export type Data = string & { readonly [DATA]: true };

/**
 * Something drawn inside a sentence (a name in its look, a mark), made by the kit's `piece`, which holds what it
 * draws. Only a drawn Text shows it; as a string (an accessible name, an option's label) it is left out.
 */
export type Piece = { readonly [PIECE]: true };

/** What a template may interpolate: a number is formatted by the locale. */
export type Hole = Text | number | Data | Piece;

/**
 * A template's parts after translation: `${n}` holes, `[keys:command-id]` (the command's binding), `*emphasis*` and
 * `` `code` ``.
 */
export type Segment =
    | { readonly plain: string }
    | { readonly hole: number }
    | { readonly keys: string }
    | { readonly emphasis: readonly Segment[] }
    | { readonly code: readonly Segment[] };

/** How a Text becomes a string: `translate` answers a key's template (undefined: the key itself, in English). */
export type TextEnv = {
    readonly translate?: ((key: string) => string | undefined) | undefined;
    readonly number?: ((value: number) => string) | undefined;
    readonly keys?: ((command: string) => string) | undefined;
};

export declare function text<const H extends readonly Hole[]>(strings: TemplateStringsArray, ...holes: H): Text;
export declare function isText(value: unknown): value is Text;
/** A Piece holding `drawn`, which only its maker reads back (`drawnOf`). */
export declare function piece(drawn: unknown): Piece;
export declare function isPiece(value: unknown): value is Piece;
export declare function drawnOf(value: Piece): unknown;
/** The template with holes numbered: text`Connected: ${model}` is `Connected: ${0}`. */
export declare function keyOf(value: Text): string;
export declare function holesOf(value: Text): readonly Hole[];
export declare function segmentsOf(template: string): Segment[];
/** The text as a plain string: marks and pieces dropped, keys formatted by `env.keys` (else left out). */
export declare function textString(value: Text, env?: TextEnv): string;
