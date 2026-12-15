import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { VIEW_SETTINGS, schemaOf } from '../public/scripts/setting-schemas.js';
import { covers } from '../src/settings-cascade.js';
import { unitOfPath } from '../src/settings-model/settings-compat.js';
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
    test('a pattern gives its metadata with the parameters it matched', () => {
        expect(schemaOf('connection/text/ooba/url')).toEqual({ connection: 'text', source: 'ooba' });
        expect(schemaOf('connection/chat/openrouter/providers')).toEqual({ connection: 'chat', source: 'openrouter', sections: ['preset.openai'], default: [] });
        expect(schemaOf('regex/scoped')).toEqual({ regex: 'scoped' });
        expect(schemaOf('view/greeting/Aria.png')).toEqual({ view: true, editsAt: 'first' });
        expect(covers(VIEW_SETTINGS, { ...schemaOf('view/charInfo/tab'), name: 'view/charInfo/tab' })).toBe(true);
    });

    test('a parameter listing its values matches only those, and a name no entry matches is no setting', () => {
        expect(schemaOf('connection/text/nowhere/url')).toBeUndefined();
        expect(schemaOf('power_user.no_such_key')).toBeUndefined();
        expect(schemaOf('preset.textgenerationwebui/rep_pen_size')).toBeUndefined();
        expect(schemaOf('view/')).toBeUndefined();
    });

    test('a name several entries match takes the one with the most characters outside parameters', () => {
        expect(schemaOf('power_user.auto_continue')).toEqual({ combine: 'merge', default: { enabled: false, allow_chat_completions: false, target_length: 400 } });
        expect(schemaOf('power_user.tokenizer')).toEqual({});
    });

    test('a default holding braces is kept as it is', () => {
        expect(schemaOf('power_user.aux_field')?.default).toBe('character_version');
    });

    test('every setting of the shipped settings, the settings area and the page has an entry', () => {
        const shipped = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
        const paths = [...pathsOf(shipped), ...FIELDS.map(field => field.path), ...PAGE_SETTINGS];
        const missing = paths.flatMap((p) => {
            const unit = unitOfPath(p.split('.'));
            return unit.kind === 'field' && schemaOf(unit.field) === undefined ? [unit.field] : [];
        });
        // The shipped settings still hold upstream's former name of the repetition penalty range, kept as it came.
        expect(missing).toEqual(['preset.textgenerationwebui/rep_pen_size']);
    });
});
