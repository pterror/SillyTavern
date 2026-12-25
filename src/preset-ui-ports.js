import sanitize from 'sanitize-filename';
import { writeBundle } from './bundle-store.js';
import { settingsDocumentOf } from './settings-documents.js';
import { PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS } from '../public/scripts/preset-file-keys.js';
import { idIn, settingsContextOf, settingsWriteContextOf } from './settings-reads.js';
import { changed, singleOf, singlesOf } from './settings-cascade.js';
import { connectionAt, templateOf } from './settings-held.js';
import { THEME_FIELDS } from '../public/scripts/theme-fields.js';
import { pagePathsOf, schemaOf, settingAtPage } from '../public/scripts/setting-schemas.js';
import { presetGroupOf } from '@st/presets/protocol';
import { bundledPresetPorts } from './bundled-preset-ports.js';
import { valueToUpstream } from '../public/scripts/upstream-values.js';
import { storyOfLayout } from './settings-model/upstream-layout.js';
import { UPSTREAM_FILES, sectionsOf } from './settings-model/upstream-files.js';
import { FOLDED_SETTINGS } from './settings-model/merged-prompts.js';
import { sectionFile } from './settings-model/presets.js';

/**
 * @param {string} name
 * @returns {import('@st/presets/protocol').GroupMeta | undefined}
 */
function groupMetaOf(name) {
    const meta = schemaOf(name);
    return meta === undefined ? undefined : { connection: meta.connection, tags: meta.tags, files: sectionsOf(name) };
}

/** @typedef {import('@st/presets/protocol').UpstreamKind} UpstreamKind */

/** Upstream settings section per preset kind. */
const SECTION_OF = Object.freeze({
    instruct: 'template.instruct', context: 'template.context', sysprompt: 'template.sysprompt', reasoning: 'template.reasoning',
    preset: 'preset.textgenerationwebui', theme: 'theme', openai: 'preset.openai', novel: 'preset.novel', kobold: 'preset.kobold',
});

/** File name when no preset supplies the values; matches upstream's master export labels. */
const KIND_LABELS = Object.freeze({
    instruct: 'Instruct Template', context: 'Context Template', sysprompt: 'System Prompt', reasoning: 'Reasoning Formatting',
    preset: 'Text Completion Preset', theme: 'Theme', openai: 'Chat Completion Preset',
});

/** @param {import('@st/presets/server').Scope} scope */
const writeContextOf = scope => settingsWriteContextOf(scope, idIn(scope.character));

/** @param {import('@st/server-ui').User} user */
function documentOf(user) {
    const document = settingsDocumentOf(user.directories);
    if (!document) throw new Error('settings not open');
    return document;
}

/**
 * @param {string} path
 * @param {unknown} value
 */
const upstreamAt = (path, value) => {
    const setting = settingAtPage(path);
    return setting === undefined ? value : valueToUpstream(setting, value);
};

/**
 * Builds an upstream-format file of `kind` from resolved `settings`, plus the settings path of each field.
 * @param {Record<string, any>} settings
 * @param {UpstreamKind} kind
 * @returns {{ file: Record<string, unknown>, paths: string[], lost?: string[] }} `lost`: what the file can't say, for people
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
    if (kind === 'openai') {
        const names = [...Object.values(UPSTREAM_FILES['preset.openai']), ...FOLDED_SETTINGS];
        const pages = names.map(name => /** @type {const} */ ([name, pagePathsOf(name)[0]]));
        const values = Object.fromEntries(pages.map(([name, page]) => [name, structuredClone(page.split('.').reduce((/** @type {any} */ at, key) => at?.[key], settings))]).filter(([, value]) => value !== undefined));
        /** @type {string[]} */
        const lost = [];
        const file = sectionFile('preset.openai', values, what => lost.push(what));
        return { file, paths: pages.map(([, page]) => page), lost };
    }
    const file = templateOf(settings, kind);
    for (const key of PRESET_EXCLUDED_KEYS) delete file[key];
    for (const key of Object.keys(file)) file[key] = upstreamAt(`power_user.${kind}.${key}`, file[key]);
    const paths = Object.keys(file).map(key => `power_user.${kind}.${key}`);
    if (kind !== 'context') return { file, paths };
    const story = storyOfLayout(settings.prompt_layout);
    return { file: { ...file, ...story.file }, paths, lost: story.lost };
}

/** @type {Omit<import('@st/presets/server').Ports, 'scopeOf'>} */
export const presetPorts = {
    async all(scope) {
        return documentOf(scope.user).presets()
            .map(preset => {
                const settings = structuredClone(singlesOf(preset));
                return { key: preset.key, name: preset.name, settings, statements: structuredClone(preset.statements), group: presetGroupOf(Object.keys(settings), groupMetaOf) };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
    },
    async create(scope, name, from) {
        const document = documentOf(scope.user);
        const statements = from === null ? [] : await document.statementsAt(writeContextOf(scope), from);
        if (statements === null) return 'The tab has no such level.';
        await document.writePresets({ put: [{ key: crypto.randomUUID(), name, statements }] });
        return null;
    },
    builtIn: () => bundledPresetPorts.sources(),
    createBuiltIn: (user, name, id) => bundledPresetPorts.createFrom(user, name, id),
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
        // `settings` replaces the preset's single-value statements; other statements are kept.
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
        if (sanitize(name) !== name) return { refused: 'The name has characters that aren’t allowed in file names.' };
        /** @type {string[]} */
        const warnings = [];
        const saved = await writeBundle(/** @type {any} */ (user.directories), SECTION_OF[kind], name, file, warnings);
        return saved === name ? { warnings } : { refused: 'The file could not be imported.' };
    },
    async exportUpstream(scope, kinds) {
        const document = documentOf(scope.user);
        const context = await settingsContextOf(/** @type {any} */ (scope.user.directories), { character: idIn(scope.character), tab: scope });
        const { settings } = document.view(context, scope.range);
        /** @type {string[]} */
        const warnings = [];
        const files = Object.fromEntries(kinds.map(kind => {
            const { file, paths, lost = [] } = upstreamFileOf(settings, kind);
            warnings.push(...lost.map(what => `${KIND_LABELS[kind]}: ${what}`));
            const [name] = document.presetsGiving(context, scope.range, paths);
            return [kind, { ...file, name: name ?? KIND_LABELS[kind] }];
        }));
        return { files, warnings };
    },
};
