import type * as Api from './app-api.ts';
import { useTab as tabOf, useUi } from './context.ts';

export type * from './app-api.ts';

export const useTab: typeof Api.useTab = tabOf;
export const useCommands: typeof Api.useCommands = () => useUi().commands;
