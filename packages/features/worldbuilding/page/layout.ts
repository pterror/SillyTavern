import type { OverviewLayout, RegionLayout } from '../protocol.ts';

// Phone breakpoint; must match public/css/mobile-styles.css.
export const PHONE = 'screen and (max-width: 1000px)';

// Must match public/css/worldbuilding.css.
const PAGE_INSET = 40;
const REGION_INSET = 17;
const CARD_MIN_WIDTH = 320;
const GAP = 14;
const ROWS_PER_REGION = 2;
// Minimum members a region shows before "+N more", even in a narrow column.
const CELLS_PER_REGION_AT_LEAST = 4;
// Regions expand at the top level and one level down; deeper regions draw as plain cards.
const NESTING_LEVELS = 2;
// Region head text is clamped to two lines of ≤80 characters; read more so the CSS clamp, not the cut, truncates it.
const CARD_TEXT_CHARACTERS = 240;
export const PLAIN_ROWS_PER_SCREEN = 8;
// Screens of top-level entries read ahead of the viewport.
export const SCREENS_AHEAD = 10;
// Card height (px) before it is drawn; must match contain-intrinsic-size in public/css/worldbuilding.css.
export const ESTIMATED_CARD_HEIGHT = 92;

// Top-level entries that fill SCREENS_AHEAD screens of a pane `height` px tall, using ESTIMATED_CARD_HEIGHT.
export const aheadIn = (height: number, columns: number): number =>
    columns * Math.max(1, Math.ceil((SCREENS_AHEAD * height) / ESTIMATED_CARD_HEIGHT));

export type PageLayout = { overview: OverviewLayout; columns: number };

export const columnsIn = (width: number): number => Math.max(1, Math.floor((width + GAP) / (CARD_MIN_WIDTH + GAP)));

export function pageLayout(paneWidth: number): PageLayout {
    const width = Math.max(CARD_MIN_WIDTH, paneWidth - 2 * PAGE_INSET);
    const levels: RegionLayout[] = Array.from({ length: NESTING_LEVELS }, (_, level) => {
        const columns = columnsIn(width - 2 * REGION_INSET * (level + 1));
        return { columns, rows: Math.max(ROWS_PER_REGION, Math.ceil(CELLS_PER_REGION_AT_LEAST / columns)) };
    });
    const overview: OverviewLayout = { regionsByNestingLevel: levels, cardTextCharacters: CARD_TEXT_CHARACTERS };
    return { overview, columns: columnsIn(width) };
}

export { sameLayout } from '../protocol.ts';
