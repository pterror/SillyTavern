import { settingsDocumentOf } from './settings-documents.js';
import { bundledId, bundledOfId, bundledPresets, bundledStatements } from './bundled-presets.js';
import { SECTION_LABELS } from './settings-model/presets.js';

/**
 * A bundled preset to start a new preset from. `id`: what `createFrom` takes; `label`: its kind, as upstream named
 * preset kinds (`SECTION_LABELS`).
 * @typedef {{ id: string, name: string, label: string }} BundledSource
 */

/** The bundled catalog as "Start from" sources for a new preset; a bundled preset is stored only by `createFrom`. */
export const bundledPresetPorts = {
    /** @returns {BundledSource[]} by kind, then name */
    sources() {
        return bundledPresets().map(({ section, name }) => ({ id: bundledId(section, name), name, label: SECTION_LABELS[section] }));
    },
    /**
     * Stores a new preset `name` holding the bundled preset's statements.
     * @param {import('@st/server-ui').User} user
     * @param {string} name
     * @param {string} id `BundledSource.id`
     * @returns {Promise<string | null>} refusal, or null once stored
     */
    async createFrom(user, name, id) {
        const document = settingsDocumentOf(user.directories);
        if (!document) throw new Error('settings not open');
        const bundled = bundledOfId(id);
        if (!bundled) return 'That bundled preset doesn’t exist.';
        if (document.presets().some(p => p.name === name)) return 'A preset with that name already exists.';
        const statements = /** @type {import('./settings-cascade.js').Statement[]} */ (bundledStatements(bundled.section, bundled.name));
        await document.writePresets({ put: [{ key: crypto.randomUUID(), name, statements }] });
        return null;
    },
};
