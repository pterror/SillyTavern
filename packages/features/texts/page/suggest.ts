import type { Suggest } from '@pterror/interact-text/suggestions';
import type { NameMacro, Named } from './names.ts';

const MENTIONABLE = ['user', 'char'] as const;
const MENTION_BEFORE = /(?:^|[\s(["'*_])@[^\s@]*$/u;
/** In characters. */
const LINE_BEFORE = 200;

/** Suggests `{{user}}` and `{{char}}` after `@`, by the names they stand for. */
export const mentions =
    (named: (name: NameMacro) => Named | undefined): Suggest =>
    (read, pos) => {
        const before = read(Math.max(0, pos - LINE_BEFORE), pos);
        if (!MENTION_BEFORE.test(before)) return undefined;
        const at = pos - before.length + before.lastIndexOf('@');
        return {
            from: at + 1,
            to: pos,
            options: MENTIONABLE.map((name) => {
                const macro = `{{${name}}}`;
                const value = named(name)?.value ?? '';
                return {
                    label: value === '' ? name : value,
                    detail: macro,
                    apply: (view, _from, to) =>
                        view.dispatch({
                            changes: { from: at, to, insert: macro },
                            selection: { anchor: at + macro.length },
                            userEvent: 'input.complete',
                        }),
                };
            }),
        };
    };
