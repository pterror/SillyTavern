import { For as SolidFor, Show as SolidShow } from 'solid-js';
import type * as Api from './api.ts';

// Solid's own control flow, typed for app code: the same functions, which draw nothing themselves. The kit draws what
// they return through drawChild.

export const Show = SolidShow as unknown as typeof Api.Show;

export const For = SolidFor as unknown as typeof Api.For;
