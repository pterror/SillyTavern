import { SETTINGS } from '../packages/features/settings/settings-index.js';
import { THEME_VARIABLES } from '../public/scripts/theme-fields.js';

/**
 * THEME_VARIABLES at their settings' defaults, plus the main color's channel variables that the checkbox tick color
 * derives from, matching what the page sets on color change.
 * @returns {string}
 */
export function themeDefaultsCss() {
    const lines = [];
    for (const [name, variable] of Object.entries(THEME_VARIABLES)) {
        const value = SETTINGS[name]?.default;
        if (typeof value !== 'string') continue;
        lines.push(`    ${variable}: ${value};`);
        if (variable !== '--SmartThemeBodyColor') continue;
        const channels = /\(([^)]*)\)/.exec(value)?.[1].split(',').map(channel => channel.trim()) ?? [];
        ['R', 'G', 'B'].forEach((channel, index) => channels[index] !== undefined && lines.push(`    --SmartThemeCheckboxBgColor${channel}: ${channels[index]};`));
    }
    return `:root {\n${lines.join('\n')}\n}\n`;
}
