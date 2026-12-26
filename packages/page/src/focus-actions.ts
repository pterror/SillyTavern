import type { AppNotices } from './app-api.ts';
import { createCommands } from './commands.ts';
import type { Commands } from './commands.ts';
import { createNotices } from './notices.ts';

// One command per `FocusAction` (field confirm/cancel, list next/previous, control activate). Elements attach their own
// handlers, resolved from the focused element outward.

export type FocusAction = 'confirm' | 'cancel' | 'next' | 'previous' | 'activate';

/** Return `false` to pass the key to the next ancestor's handler, then to other listeners */
export type Handler = (event: Event) => boolean | void;

export type Actions = Partial<Record<FocusAction, Handler>> & {
    /** Defaults to true */
    when?: () => boolean;
};

export type FocusActions = {
    /**
     * Applies to the element and its descendants. Tried after actions attached earlier to the same element. Returns a
     * detach function.
     */
    attach: (element: Element, actions: Actions) => () => void;
    /** Combined handler of the focused element and its ancestors, nearest first; undefined if none */
    of: (action: FocusAction) => Handler | undefined;
};

export function createFocusActions(commands: Commands, t: (text: string) => string): FocusActions {
    const attached = new WeakMap<Element, Actions[]>();

    const of = (action: FocusAction): Handler | undefined => {
        const handlers: Handler[] = [];
        let at: Element | null = typeof document === 'undefined' ? null : document.activeElement;
        while (at) {
            for (const actions of attached.get(at) ?? []) {
                const handler = actions[action];
                if (handler && actions.when?.() !== false) handlers.push(handler);
            }
            // A modal owns its keyboard scope; ancestors behind it must not consume native dialog dismissal.
            if (at.matches('dialog:modal')) break;
            at = at.parentElement;
        }
        if (handlers.length === 0) return undefined;
        return (event) => (handlers.some((handler) => handler(event) !== false) ? undefined : false);
    };

    const command = (action: FocusAction, label: string, keys: readonly string[], typing: boolean) => ({
        id: `focus.${action}`,
        label,
        category: t('Fields and lists'),
        keys,
        typing,
        when: () => of(action) !== undefined,
        run: (event: Event) => of(action)?.(event),
    });

    commands.register(
        [
            command('confirm', t('Confirm'), ['Enter', '$mod+Enter'], true),
            command('cancel', t('Cancel'), ['Escape'], true),
            command('next', t('Next item'), ['ArrowDown'], true),
            command('previous', t('Previous item'), ['ArrowUp'], true),
            command('activate', t('Activate'), ['Enter', 'Space'], false),
        ],
        { everywhere: true },
    );

    return {
        attach(element, actions) {
            const own = { ...actions };
            attached.set(element, [...(attached.get(element) ?? []), own]);
            return () => {
                const left = (attached.get(element) ?? []).filter((each) => each !== own);
                if (left.length > 0) attached.set(element, left);
                else attached.delete(element);
            };
        },
        of,
    };
}

/** For tests that mount a surface standalone */
export function testCommands(): { commands: Commands; focusActions: FocusActions; notices: AppNotices } {
    const commands = createCommands();
    const focusActions = createFocusActions(commands, (text) => text);
    return { commands, focusActions, notices: createNotices().notices };
}
