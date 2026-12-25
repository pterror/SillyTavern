import { createContext, useContext } from 'solid-js';
import type { OnChange, View } from '@st/kit';
import type { Editor, Source } from '../settings-index.js';

/** A dedicated editor for a setting no generic control can change, owned by another feature. */
export type EditorComponent = (props: { setting: string; value: unknown; onChange: OnChange<unknown> }) => View;

/**
 * One entry per Editor, given by the composition root (a feature can't import another). `null`: no editor yet, so the
 * settings it edits aren't shown. `pick:…`: in place of the generic control of a `pick` from that source.
 */
export type Editors = { readonly [E in Editor]: EditorComponent | null } & {
    readonly [P in `pick:${Source}`]?: EditorComponent;
};

const EditorsContext = createContext<Editors | null>(null);

export const EditorsProvider = EditorsContext;

/** The root's editor for each Editor; without an EditorsProvider (tests), none. */
export function useEditors(): (editor: keyof Editors) => EditorComponent | null {
    const editors = useContext(EditorsContext);
    return (editor) => editors?.[editor] ?? null;
}
