import { createContext, useContext } from 'solid-js';

/**
 * Whether what is drawn here is in reach: under the pointer, holding focus, or what a reader acts on next. A list
 * that draws every row says so for each row. Out of reach, a button is drawn as the same elements without what
 * makes it one of interact's widgets (its listeners, its measuring, its state), which costs more than everything
 * else in a row; a press still does what the button does. By default everything is in reach.
 */
const ReachContext = createContext<() => boolean>(() => true);

export const ReachProvider = ReachContext;

export const useReach = (): (() => boolean) => useContext(ReachContext);

// As interact draws the live region of a widget, so that one coming into reach changes no layout.
export const STATUS_STYLE =
    'position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;';
