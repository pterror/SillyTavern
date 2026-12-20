import type { Text } from './text.js';

/** A Text from its JSON (`{ text: key, holes }`), as an action's error or a view carries it. */
export declare function fromWire(json: unknown): Text;
