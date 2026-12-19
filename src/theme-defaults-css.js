import { SETTINGS } from '../packages/areas/settings/settings-index.js';

/**
 * CSS variables (`css` of each theme color) at their defaults, plus the main color's channel variables that the
 * checkbox tick color derives from, matching what the page sets on color change.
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
