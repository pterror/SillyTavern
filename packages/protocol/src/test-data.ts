import type { Data } from './text.js';

/** For tests standing in for the server, which is where user content is marked as Data. */
export const data = (value: string): Data => value as Data;
