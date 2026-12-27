import { createContext, useContext } from 'solid-js';

/**
 * Whether what is drawn here is in reach: where a reader is about to act. A list that draws every row says so for
 * each row. Out of reach, a button is drawn as the same elements without what makes it one of interact's widgets
 * (its listeners, its measuring, its state), which costs more than everything else in a row. A press on it, by
 * pointer or key, still does what the button does; a menu button becomes the widget as it is pressed.
 *
 * The two are different elements, so a list changes a row's reach only while no press can be under way on it.
 * By default everything is in reach.
 */
const ReachContext = createContext<() => boolean>(() => true);

export const ReachProvider = ReachContext;

export const useReach = (): (() => boolean) => useContext(ReachContext);

// As interact draws the live region of a widget, so that one coming into reach changes no layout.
export const STATUS_STYLE =
    'position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;';
