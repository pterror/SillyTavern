import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { pageDefaults, pagePathsOf, schemaOf, settingAtPage, settingNames } from '../public/scripts/setting-schemas.js';
import { settingsToUpdate } from '../public/scripts/chat-completion-defaults.js';
import { setting_names } from '../public/scripts/textgen-setting-names.js';
import { DOCUMENTED_LOSSES, unitOfPath } from '../src/settings-model/settings-compat.js';
import { FIELDS } from '../packages/areas/settings/protocol.ts';
import { PAGE_SETTINGS } from '../public/scripts/page-setting-names.js';

const CONTENT = path.join(import.meta.dirname, '..', 'default', 'content');

/**
 * Page paths of `settings`, stopping at each path `unitOfPath` doesn't call a container.
 * @param {Record<string, any>} settings
 * @returns {string[]}
 */
function pathsOf(settings) {
    /** @type {string[]} */
    const out = [];
    const walk = (/** @type {unknown} */ value, /** @type {string[]} */ keys) => {
        const unit = keys.length ? unitOfPath(keys) : { kind: 'container' };
        if (unit.kind !== 'container') {
            out.push(keys.join('.'));
            return;
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) for (const [key, inner] of Object.entries(value)) walk(inner, [...keys, key]);
    };
    walk(settings, []);
    return out;
}

describe('setting-schemas', () => {
    test('pagePathsOf paths are unique and settingAtPage maps each back', () => {
        const paths = settingNames().flatMap(name => pagePathsOf(name));
        expect(paths.length).toBe(new Set(paths).size);
        for (const name of settingNames()) for (const path of pagePathsOf(name)) expect(settingAtPage(path)).toBe(name);
    });

    test('default settings.json, FIELDS and PAGE_SETTINGS hold only known settings', () => {
        const shipped = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
        const unknown = pathsOf(shipped).filter(p => unitOfPath(p.split('.')).kind === 'unknown' && !Object.hasOwn(DOCUMENTED_LOSSES, p));
        // Unread keys that an import drops; `rep_pen_size` is upstream's old name for the repetition penalty range.
        expect(unknown).toEqual(['api_server', 'preset_settings', 'textgenerationwebui_settings.rep_pen_size']);
        expect(FIELDS.filter(field => settingAtPage(field.path) !== field.setting)).toEqual([]);
        expect(PAGE_SETTINGS.filter(name => schemaOf(name) === undefined)).toEqual([]);
    });

    test('settingsToUpdate and setting_names keys are settings', () => {
        expect(Object.values(settingsToUpdate).map(([, key]) => `oai_settings.${key}`).filter(p => settingAtPage(p) === undefined)).toEqual([]);
        expect(setting_names.map(key => `textgenerationwebui_settings.${key}`).filter(p => settingAtPage(p) === undefined)).toEqual([]);
    });

    test('pageDefaults returns schema defaults in page shape, a new copy per call', () => {
        expect(pageDefaults('power_user.reasoning')).toEqual({ prefix: '<think>', suffix: '</think>', separator: '\n', auto_parse: false, add_to_prompts: false, auto_expand: false, show_hidden: false, max_additions: 1 });
        const one = pageDefaults('nai_settings');
        expect(one.mirostat_lr).toBe(1);
        expect(one.order).toEqual(/** @type {any} */ (schemaOf('novel/order')).default);
        one.order.push(9);
        expect(pageDefaults('nai_settings').order).not.toContain(9);
    });
});
