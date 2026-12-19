import sanitize from 'sanitize-filename';
import { writeBundle } from './bundle-store.js';
import { settingsDocumentOf } from './settings-documents.js';
import { PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS } from '../public/scripts/preset-file-keys.js';
import { settingsContextOf, settingsWriteContextOf } from './settings-reads.js';
import { changed, singleOf, singlesOf } from './settings-cascade.js';
import { connectionAt, templateOf } from './settings-held.js';
import { THEME_FIELDS } from '../public/scripts/theme-fields.js';
import { settingAtPage } from '../public/scripts/setting-schemas.js';
import { valueToUpstream } from '../public/scripts/upstream-values.js';

/** @typedef {import('@st/presets/protocol').UpstreamKind} UpstreamKind */

/** The section of upstream's files of each kind. */
const SECTION_OF = Object.freeze({
    instruct: 'template.instruct', context: 'template.context', sysprompt: 'template.sysprompt', reasoning: 'template.reasoning',
    preset: 'preset.textgenerationwebui', theme: 'theme',
});

/** A file's name when no preset gives its values: what upstream's master files call the kind. */
const KIND_LABELS = Object.freeze({
    instruct: 'Instruct Template', context: 'Context Template', sysprompt: 'System Prompt', reasoning: 'Reasoning Formatting',
    preset: 'Text Completion Preset', theme: 'Theme',
});

/** @param {import('@st/presets/server').Scope} scope */
const contextOf = ({ owner }) => ({
    avatar: owner && 'avatar' in owner ? owner.avatar : null,
    groupId: owner && 'group' in owner ? owner.group : null,
});

/** @param {import('@st/presets/server').Scope} scope */
const writeContextOf = scope => settingsWriteContextOf(scope, scope.owner);

/** @param {import('@st/server-ui').User} user */
function documentOf(user) {
    const document = settingsDocumentOf(user.directories);
    if (!document) throw new Error('The settings are not open.');
    return document;
}

/**
 * The value at a path of the page's settings, in upstream's form.
 * @param {string} path
 * @param {unknown} value
 */
const upstreamAt = (path, value) => {
    const setting = settingAtPage(path);
    return setting === undefined ? value : valueToUpstream(setting, value);
};

/**
 * An upstream file of the kind holding the settings as they are resolved, keyed as upstream's file is and its values
 * in upstream's forms, with the page's path of each.
 * @param {Record<string, any>} settings
 * @param {UpstreamKind} kind
 * @returns {{ file: Record<string, unknown>, paths: string[] }}
 */
function upstreamFileOf(settings, kind) {
    if (kind === 'preset') {
        const object = settings.textgenerationwebui_settings ?? {};
        /** @type {Record<string, unknown>} */
        const file = {};
        const paths = [];
        for (const [key, value] of Object.entries(object)) {
            const path = `textgenerationwebui_settings.${key}`;
            if (PRESET_EXCLUDED_KEYS.includes(key) || connectionAt(path) !== undefined) continue;
            file[key] = structuredClone(upstreamAt(path, value));
            paths.push(path);
        }
        for (const [key, setting] of Object.entries(TEXT_PRESET_LENGTH_KEYS)) {
            file[key] = settings[setting];
            paths.push(setting);
        }
        return { file, paths };
    }
    if (kind === 'theme') {
        return { file: Object.fromEntries(THEME_FIELDS.map(field => [field, structuredClone(upstreamAt(`power_user.${field}`, settings.power_user?.[field]))])), paths: THEME_FIELDS.map(field => `power_user.${field}`) };
    }
    const file = templateOf(settings, kind);
    for (const key of PRESET_EXCLUDED_KEYS) delete file[key];
    for (const key of Object.keys(file)) file[key] = upstreamAt(`power_user.${kind}.${key}`, file[key]);
    return { file, paths: Object.keys(file).map(key => `power_user.${kind}.${key}`) };
}

/** @type {Omit<import('@st/presets/server').Ports, 'scopeOf'>} */
export const presetPorts = {
    async all(scope) {
        return documentOf(scope.user).presets()
            .map(preset => ({ name: preset.name, settings: structuredClone(singlesOf(preset)) }))
            .sort((a, b) => a.name.localeCompare(b.name));
    },
    async create(scope, name, from) {
        const document = documentOf(scope.user);
        const statements = from === null ? [] : await document.statementsAt(writeContextOf(scope), from);
        if (statements === null) return 'The tab has no such level.';
        await document.writePresets({ put: [{ key: crypto.randomUUID(), name, statements }] });
        return null;
    },
    async renamePreset(user, name, to) {
        const document = documentOf(user);
        const preset = document.presets().find(p => p.name === name);
        if (!preset) return 'The preset no longer exists.';
        if (to !== name && document.presets().some(p => p.name === to)) return 'A preset with that name already exists.';
        await document.writePresets({ put: [{ ...preset, name: to }] });
        return null;
    },
    async removePreset(user, name) {
        const document = documentOf(user);
        const preset = document.presets().find(p => p.name === name);
        if (!preset) return 'The preset no longer exists.';
        await document.writePresets({ delete: [preset.key] });
        return null;
    },
    async putPreset(user, name, settings) {
        const document = documentOf(user);
        const preset = document.presets().find(p => p.name === name);
        // The settings are the values the preset states each alone; its other statements stay.
        const others = (preset?.statements ?? []).filter(statement => singleOf(statement) === undefined);
        await document.writePresets({ put: [{ key: preset?.key ?? crypto.randomUUID(), name, statements: changed(others, { set: structuredClone(settings) }) }] });
        return null;
    },
    async applyPreset(scope, name, show) {
        const document = documentOf(scope.user);
        const preset = document.presets().find(p => p.name === name);
        if (!preset) return 'The preset no longer exists.';
        return document.switchAt(writeContextOf(scope), scope.range, preset.key, true, { show });
    },
    async importUpstream(user, kind, name, file) {
        if (sanitize(name) !== name) return { refused: 'The name can’t be a file name.' };
        /** @type {string[]} */
        const warnings = [];
        const saved = await writeBundle(/** @type {any} */ (user.directories), SECTION_OF[kind], name, file, warnings);
        return saved === name ? { warnings } : { refused: 'The file could not be imported.' };
    },
    async exportUpstream(scope, kinds) {
        const document = documentOf(scope.user);
        const context = await settingsContextOf(/** @type {any} */ (scope.user.directories), { ...contextOf(scope), tab: scope });
        const { settings } = document.view(context, scope.range);
        return Object.fromEntries(kinds.map(kind => {
            const { file, paths } = upstreamFileOf(settings, kind);
            const [name] = document.presetsGiving(context, scope.range, paths);
            return [kind, { ...file, name: name ?? KIND_LABELS[kind] }];
        }));
    },
};
