import { SETTINGS } from '../packages/features/settings/settings-index.js';
import { tokenOf } from '@st/settings/protocol';

/**
 * Each token setting's custom property at the setting's default.
 * @returns {string}
 */
export function themeDefaultsCss() {
    const lines = [];
    for (const schema of Object.values(SETTINGS)) {
        const token = tokenOf(schema, schema.default);
        if (token !== null) lines.push(`    ${token.property}: ${token.value};`);
    }
    return `:root {\n${lines.join('\n')}\n}\n`;
}
