import { SETTINGS } from '../packages/areas/settings/settings-index.js';

/**
 * The stylesheet's variables the theme colors set (their `css`), at the colors' defaults; the main color's channels too,
 * which the checkboxes' tick color is reckoned from, as the page sets them when the color changes.
 * @returns {string}
 */
export function themeDefaultsCss() {
    const lines = [];
    for (const data of Object.values(SETTINGS)) {
        if (data.css === undefined || typeof data.default !== 'string') continue;
        lines.push(`    ${data.css}: ${data.default};`);
        if (data.css !== '--SmartThemeBodyColor') continue;
        const channels = /\(([^)]*)\)/.exec(data.default)?.[1].split(',').map(channel => channel.trim()) ?? [];
        ['R', 'G', 'B'].forEach((channel, index) => channels[index] !== undefined && lines.push(`    --SmartThemeCheckboxBgColor${channel}: ${channels[index]};`));
    }
    return `:root {\n${lines.join('\n')}\n}\n`;
}
