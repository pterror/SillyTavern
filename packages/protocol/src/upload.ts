declare const UPLOAD: unique symbol;

/**
 * A file the person chose, sent with an action (`AppClient.send`). At run time it is the browser's `File`; only the
 * kit's `chooseFiles` makes one, so app code, which has no DOM, can send a file without holding one.
 */
export type Upload = { readonly name: string; readonly [UPLOAD]: true };
