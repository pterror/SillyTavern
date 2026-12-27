import { keyOf } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { Tone } from './api.ts';

// The label as written in source (its key), so the answer is the same in every language. "Deleted" and "Removes"
// are not the words.
const DELETES = /^(?:Delete|Remove)(?![a-z])/;

/**
 * The tone a control is drawn in. One that deletes or removes is `danger` whatever tone it was given, and it is one
 * when its label begins with "Delete" or "Remove" (docs/design/ui-words.md): no page sets that. Everything in the kit
 * that draws a pressable label (a button, a menu item, a tool) asks here.
 */
export const toneOf = (label: Text | undefined, tone?: Tone | undefined): Tone =>
    label !== undefined && DELETES.test(keyOf(label)) ? 'danger' : (tone ?? 'normal');
