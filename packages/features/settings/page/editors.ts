import { createContext, useContext } from 'solid-js';
import type { OnChange, View } from '@st/kit';
import type { Editor } from '../settings-index.js';

/** A dedicated editor for a setting no generic control can change, owned by another feature. */
export type EditorComponent = (props: { setting: string; value: unknown; onChange: OnChange<unknown> }) => View;

/**
 * One entry per Editor, given by the composition root (a feature can't import another). `null`: no editor yet, so the
 * settings it edits aren't shown.
 */
export type Editors = { readonly [E in Editor]: EditorComponent | null };

const EditorsContext = createContext<Editors | null>(null);

export const EditorsProvider = EditorsContext;

/** The root's editor for each Editor; without an EditorsProvider (tests), none. */
export function useEditors(): (editor: Editor) => EditorComponent | null {
    const editors = useContext(EditorsContext);
    return (editor) => editors?.[editor] ?? null;
}
