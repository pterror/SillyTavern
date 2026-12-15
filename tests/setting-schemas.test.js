import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { VIEW_SETTINGS, pagePathsOf, schemaOf, settingAtPage, settingNames } from '../public/scripts/setting-schemas.js';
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
        expect(schemaOf('connection/chat/openrouter/providers')).toEqual({ page: ['oai_settings.openrouter_providers'], sections: ['preset.openai'], connection: 'chat', source: 'openrouter', default: [] });
        expect(schemaOf('connection/text/url')).toEqual({ connection: 'text' });
        expect(schemaOf('regex/scoped')).toEqual({ regex: 'scoped' });
        expect(schemaOf('power_user.auto_continue')).toEqual({ page: ['power_user.auto_continue'], combine: 'merge', default: { enabled: false, allow_chat_completions: false, target_length: 400 } });
    });

    test('a name no entry has is no setting', () => {
        expect(schemaOf('connection/text/ooba/url')).toBeUndefined();
        expect(schemaOf('power_user.no_such_key')).toBeUndefined();
        expect(schemaOf('preset.textgenerationwebui/rep_pen_size')).toBeUndefined();
    });

    test('a view setting is one until their names are settled', () => {
        expect(schemaOf('view/charInfo/tab')).toEqual({ view: true, editsAt: 'first' });
        expect(covers(VIEW_SETTINGS, { ...schemaOf('view/charInfo/tab'), name: 'view/charInfo/tab' })).toBe(true);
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
});
