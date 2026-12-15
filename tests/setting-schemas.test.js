import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { VIEW_SETTINGS, pageDefaults, pagePathsOf, schemaOf, settingAtPage, settingNames } from '../public/scripts/setting-schemas.js';
import { settingsToUpdate } from '../public/scripts/chat-completion-defaults.js';
import { setting_names } from '../public/scripts/textgen-setting-names.js';
import { themeDefaultsCss } from '../src/theme-defaults-css.js';
import { covers } from '../src/settings-cascade.js';
import { DOCUMENTED_LOSSES, unitOfPath } from '../src/settings-model/settings-compat.js';
import { FIELDS } from '../packages/areas/settings/protocol.ts';
import { PAGE_SETTINGS } from '../public/scripts/page-setting-names.js';

const CONTENT = path.join(import.meta.dirname, '..', 'default', 'content');

/**
 * The page's paths of a settings object, down to the leaves the units take whole.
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

describe('the settings schema', () => {
    test('a setting\'s metadata is its entry\'s, by its whole name', () => {
        expect(schemaOf('connection/openrouter/providers')).toEqual({ page: ['oai_settings.openrouter_providers', 'textgenerationwebui_settings.openrouter_providers'], connection: 'option', default: [] });
        expect(schemaOf('connection/mode')).toEqual({ connection: 'mode', default: 'chat' });
        expect(schemaOf('regex/scoped')).toEqual({ regex: 'scoped' });
        expect(schemaOf('auto_continue')).toEqual({ page: ['power_user.auto_continue'], combine: 'merge', default: { enabled: false, allow_chat_completions: false, target_length: 400 } });
    });

    test('a name no entry has is no setting', () => {
        expect(schemaOf('connection/chat/custom/url')).toBeUndefined();
        expect(schemaOf('power_user.no_such_key')).toBeUndefined();
        expect(schemaOf('preset.textgenerationwebui/rep_pen_size')).toBeUndefined();
    });

    test('a view setting is an entry of its own, stated where it is edited', () => {
        expect(schemaOf('char_info/tab')).toEqual({ view: true, editsAt: 'first' });
        expect(covers(VIEW_SETTINGS, { ...schemaOf('char_info/tab'), name: 'char_info/tab' })).toBe(true);
        expect(schemaOf('view/charInfo/tab')).toBeUndefined();
    });

    test('each path of the page\'s settings holds one setting at most, and gives it back', () => {
        const paths = settingNames().flatMap(name => pagePathsOf(name));
        expect(paths.length).toBe(new Set(paths).size);
        for (const name of settingNames()) for (const path of pagePathsOf(name)) expect(settingAtPage(path)).toBe(name);
    });

    test('every value of the shipped settings, the settings area and the page is a setting\'s or known', () => {
        const shipped = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
        const unknown = pathsOf(shipped).filter(p => unitOfPath(p.split('.')).kind === 'unknown' && !Object.hasOwn(DOCUMENTED_LOSSES, p));
        // Keys nothing reads, which an import drops; `rep_pen_size` is upstream's former name of the repetition
        // penalty range.
        expect(unknown).toEqual(['api_server', 'preset_settings', 'textgenerationwebui_settings.rep_pen_size']);
        expect(FIELDS.filter(field => settingAtPage(field.path) !== field.setting)).toEqual([]);
        expect(PAGE_SETTINGS.filter(name => schemaOf(name) === undefined)).toEqual([]);
    });

    test('the page\'s lists of its controls name settings', () => {
        expect(Object.values(settingsToUpdate).map(([, key]) => `oai_settings.${key}`).filter(p => settingAtPage(p) === undefined)).toEqual([]);
        expect(setting_names.map(key => `textgenerationwebui_settings.${key}`).filter(p => settingAtPage(p) === undefined)).toEqual([]);
    });

    test('the page\'s defaults are the settings\' defaults, in the page\'s shape, each call a new copy', () => {
        expect(pageDefaults('power_user.reasoning')).toEqual({ prefix: '<think>', suffix: '</think>', separator: '\n', auto_parse: false, add_to_prompts: false, auto_expand: false, show_hidden: false, max_additions: 1 });
        const one = pageDefaults('nai_settings');
        expect(one.mirostat_lr).toBe(1);
        expect(one.order).toEqual(/** @type {any} */ (schemaOf('novel/order')).default);
        one.order.push(9);
        expect(pageDefaults('nai_settings').order).not.toContain(9);
    });

    test('the theme colors\' defaults are the stylesheet\'s', () => {
        const css = themeDefaultsCss();
        expect(css).toContain('--SmartThemeBodyColor: rgb(220, 220, 210);');
        expect(css).toContain('--SmartThemeCheckboxBgColorB: 210;');
        const sheet = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');
        for (const name of settingNames()) {
            const variable = schemaOf(name)?.css;
            if (variable !== undefined) expect(sheet).not.toContain(`${variable}:`);
        }
    });
});
