import { SETTINGS } from '../packages/features/settings/settings-index.js';
import { tokenOf } from '@st/settings/protocol';

const MAIN_TEXT_COLOR = '--SmartThemeBodyColor';

/**
 * Each token setting's custom property at the setting's default, plus the main color's channel variables that the
 * checkbox tick color derives from, matching what the page sets on color change.
 * @returns {string}
 */
export function themeDefaultsCss() {
    const lines = [];
    for (const schema of Object.values(SETTINGS)) {
        const token = tokenOf(schema, schema.default);
        if (token === null) continue;
        lines.push(`    ${token.property}: ${token.value};`);
        if (token.property !== MAIN_TEXT_COLOR) continue;
        const channels = /\(([^)]*)\)/.exec(token.value)?.[1].split(',').map(channel => channel.trim()) ?? [];
        ['R', 'G', 'B'].forEach((channel, index) => channels[index] !== undefined && lines.push(`    --SmartThemeCheckboxBgColor${channel}: ${channels[index]};`));
    }
    return `:root {\n${lines.join('\n')}\n}\n`;
}
