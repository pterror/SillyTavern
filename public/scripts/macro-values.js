import { getRequestHeaders } from './request-headers.js';
import { settingsCarrier, settingsSavedOf } from './settings-carrier.js';
import { nameMacrosIn } from './name-macros.js';

export { setSettingsCarrier } from './settings-carrier.js';

/**
 * @typedef {object} MacroScope
 * @property {string} [avatar_url]
 * @property {string} [group_id]
 * @property {string | null} [at]
 * @property {string} [name2]
 * @property {string} [persona] Persona the texts were written with; absent means the chat's current persona.
 */

/**
 * Card descriptions shown in name macro pills. `user` is the persona's; `char` is the character's, or the members'
 * when `{{char}}` refers to a group; `group` is the members'. `avatars`: of the characters that `user` and `char` describe.
 * @typedef {{ avatar: string, name: string, about: string }} MemberAbout
 * @typedef {{ user?: string, char?: string | MemberAbout[], group?: MemberAbout[], avatars?: { user?: string, char?: string } }} MentionAbout
 * @typedef {{ values: (string | null)[], about: MentionAbout }} MacroFill
 */

/**
 * @typedef {object} Batch
 * @property {MacroScope} scope
 * @property {string[]} macros
 * @property {Promise<MacroFill>} answer
 */

/** @type {Map<string, Batch>} */
const batches = new Map();

/**
 * @param {Batch} batch
 * @returns {Promise<MacroFill>}
 */
async function send(batch) {
    await Promise.resolve();
    batches.delete(JSON.stringify(batch.scope));
    const { macros, scope } = batch;
    const carrier = settingsCarrier();
    const changes = carrier.take();
    /** @type {Response | null} */
    let response = null;
    try {
        response = await fetch('/api/macros/values', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ ...scope, macros, ...(changes ? { settings_changes: changes } : {}) }),
        });
        const macroFill = await response.json().catch(() => null);
        if (changes) {
            const saved = settingsSavedOf(response);
            if (saved) await carrier.saved(saved, changes.keys);
            else if (macroFill?.settings_not_saved) await carrier.conflicted(macroFill.conflictingKeys ?? undefined);
            else carrier.returned(changes);
        }
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const values = macroFill?.values;
        if (!Array.isArray(values)) throw new Error('/api/macros/values: response has no values');
        return { values: macros.map((_, i) => (typeof values[i] === 'string' ? values[i] : null)), about: aboutIn(macroFill.about) };
    } catch (error) {
        if (changes && !response) carrier.returned(changes);
        console.error('fetchMacroValues failed:', error);
        throw error;
    }
}

/**
 * Requests made in the same microtask for the same scope are batched into one request.
 * @param {string[]} macros
 * @param {MacroScope} scope
 * @returns {Promise<MacroFill>} `values` aligned with `macros`, null for anything but a name macro. Rejects if the
 *   request fails.
 */
export async function fetchMacroValues(macros, scope) {
    if (macros.length === 0) return { values: [], about: {} };
    const key = JSON.stringify(scope);
    let batch = batches.get(key);
    if (!batch) {
        batch = { scope, macros: [], answer: Promise.resolve({ values: [], about: {} }) };
        batch.answer = send(batch);
        batches.set(key, batch);
    }
    const start = batch.macros.length;
    batch.macros.push(...macros);
    const { values, about } = await batch.answer;
    return { values: values.slice(start, start + macros.length), about };
}

/**
 * Macro values shared by every text rendered in one scope (message, editor, swipe, preview, chat box).
 * @typedef {object} CachedScope
 * @property {MacroScope} scope Most recent scope requested with.
 * @property {Map<string, string | null>} values By macro source; null for anything but a name macro.
 * @property {MentionAbout} about
 * @property {Map<string, Promise<void>>} pendingFetches In-flight requests by macro source.
 * @property {number} version Bumped on every change, so renders made with an older version are redone.
 * @property {object} epoch Replaced on invalidation; a response is applied only if the epoch is unchanged.
 */

/**
 * Keyed by `macroScopeKey`: avatar_url, group_id, name2 (absent for the user) and persona (absent for the current one).
 * `at` is not part of the key; requests use the latest.
 * @type {Map<string, CachedScope>}
 */
const cachedScopes = new Map();

/** @type {() => void} */
let heard = () => {};
let hearing = false;

/**
 * @param {() => void} listener Called once per microtask in which any scope's values changed.
 */
export function onMacroValuesChanged(listener) {
    heard = listener;
}

function changed() {
    if (hearing) return;
    hearing = true;
    queueMicrotask(() => {
        hearing = false;
        heard();
    });
}

/**
 * Call when the open chat changes: notifies the listener so texts re-render in their new scope and request missing
 * values.
 */
export function macroScopesChanged() {
    changed();
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
const named = value => (typeof value === 'string' && value !== '' ? value : null);

/**
 * @param {MacroScope} scope
 * @returns {string}
 */
export function macroScopeKey(scope) {
    return JSON.stringify([named(scope.avatar_url), named(scope.group_id), typeof scope.name2 === 'string' ? scope.name2 : null, named(scope.persona)]);
}

/**
 * @param {MacroScope} scope
 * @returns {CachedScope}
 */
function cachedScope(scope) {
    const key = macroScopeKey(scope);
    let entry = cachedScopes.get(key);
    if (!entry) {
        entry = { scope, values: new Map(), about: {}, pendingFetches: new Map(), version: 0, epoch: {} };
        cachedScopes.set(key, entry);
    }
    entry.scope = scope;
    return entry;
}

/**
 * @param {CachedScope} entry
 * @param {[string, string | null][]} values
 * @param {MentionAbout} [about]
 */
function learn(entry, values, about = {}) {
    let any = false;
    for (const [source, value] of values) {
        if (entry.values.get(source) === value && entry.values.has(source)) continue;
        entry.values.set(source, value);
        any = true;
    }
    for (const [name, text] of Object.entries(about)) {
        if (JSON.stringify(entry.about[/** @type {keyof MentionAbout} */ (name)]) === JSON.stringify(text)) continue;
        entry.about = { ...entry.about, [name]: text };
        any = true;
    }
    if (!any) return false;
    entry.version += 1;
    changed();
    return true;
}

/**
 * @param {unknown} values
 * @returns {[string, string | null][]}
 */
function valuesIn(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return [];
    return Object.entries(values).flatMap(([source, value]) => (typeof value === 'string' || value === null ? [[source, value]] : []));
}

/**
 * @param {unknown} about
 * @returns {MentionAbout}
 */
function aboutIn(about) {
    if (!about || typeof about !== 'object') return {};
    const { user, char, group } = /** @type {Record<string, unknown>} */ (about);
    /** @type {(member: any) => member is MemberAbout} */
    const isMember = member => Boolean(member) && typeof member.avatar === 'string' && typeof member.name === 'string' && typeof member.about === 'string';
    return {
        ...(typeof user === 'string' ? { user } : {}),
        ...(typeof char === 'string' ? { char } : Array.isArray(char) ? { char: char.filter(isMember) } : {}),
        ...(Array.isArray(group) ? { group: group.filter(isMember) } : {}),
    };
}

/**
 * @param {MacroScope} scope
 * @returns {number} `CachedScope.version`, 0 if not cached.
 */
function macroValuesVersion(scope) {
    return cachedScopes.get(macroScopeKey(scope))?.version ?? 0;
}

/**
 * @typedef {{ speaker: string | null, persona?: string, values: Record<string, string | null>, about?: MentionAbout }} ScopeValues
 *   Name macro values for one speaker as a server response carries them. `speaker` null means the user; `persona`
 *   absent means the chat's current persona.
 */

/**
 * @param {MacroScope} owner
 * @param {string | null} speaker
 * @param {unknown} [persona]
 * @returns {MacroScope}
 */
export const speakerScope = (owner, speaker, persona = null) => {
    const rest = { ...owner };
    delete rest.name2;
    delete rest.persona;
    return { ...rest, ...(speaker === null ? {} : { name2: speaker }), ...(named(persona) ? { persona: /** @type {string} */ (persona) } : {}) };
};

/**
 * Caches macro values from a server response.
 * @param {MacroScope} owner `avatar_url` or `group_id`.
 * @param {unknown} scopeValues `ScopeValues[]` from the response.
 */
export function takeMacroValues(owner, scopeValues) {
    if (!Array.isArray(scopeValues)) return;
    for (const each of scopeValues) {
        if (!each || typeof each !== 'object' || (each.speaker !== null && typeof each.speaker !== 'string')) continue;
        const values = valuesIn(each.values);
        if (values.length) learn(cachedScope(speakerScope(owner, each.speaker, each.persona)), values, aboutIn(each.about));
    }
}

/**
 * Caches name macro values that arrived with a text.
 * @param {MacroScope} scope
 * @param {unknown} values Value by macro source.
 * @param {unknown} [about] `MentionAbout`.
 */
export function takeScopeMacroValues(scope, values, about) {
    const taken = valuesIn(values);
    if (taken.length) learn(cachedScope(scope), taken, aboutIn(about));
}

/**
 * @typedef {{ avatar_url?: string, group_id?: string, speaker: string | null, persona?: string }} CachedScopeName
 *   Scope in request form. No `avatar_url` or `group_id` means no chat or card.
 */

/**
 * Cached macro sources by scope. Sent with actions that may change any value, so the response carries fresh values
 * for `replaceMacroValues`.
 * @returns {(CachedScopeName & { sources: string[] })[]}
 */
export function cachedMacroSources() {
    return [...cachedScopes.values()].flatMap((entry) => {
        if (entry.values.size === 0) return [];
        const avatar = named(entry.scope.avatar_url);
        const group = named(entry.scope.group_id);
        return [{
            ...(avatar ? { avatar_url: avatar } : {}),
            ...(group ? { group_id: group } : {}),
            speaker: typeof entry.scope.name2 === 'string' ? entry.scope.name2 : null,
            ...(named(entry.scope.persona) ? { persona: entry.scope.persona } : {}),
            sources: [...entry.values.keys()],
        }];
    });
}

/**
 * Cached macro sources of user scopes (no `name2`, no `persona`) across all chats. Sent when opening a chat so the
 * response carries their values for it.
 * @returns {string[]}
 */
export function cachedPersonMacroSources() {
    const sources = new Set();
    for (const entry of cachedScopes.values()) {
        if (typeof entry.scope.name2 !== 'string' && !named(entry.scope.persona)) for (const source of entry.values.keys()) sources.add(source);
    }
    return [...sources];
}

/**
 * Replaces the whole cache with a response to `cachedMacroSources`. Scopes missing from the response are emptied and
 * refetched on next render. In-flight requests are discarded (epoch reset) and their scopes re-render to ask again.
 * @param {unknown} scopeValues `CachedScopeName` entries, each with `values`.
 */
export function replaceMacroValues(scopeValues) {
    /** @type {Map<string, { scope: MacroScope, values: Map<string, string | null>, about: MentionAbout }>} */
    const fresh = new Map();
    for (const each of Array.isArray(scopeValues) ? scopeValues : []) {
        if (!each || typeof each !== 'object' || (each.speaker !== null && typeof each.speaker !== 'string')) continue;
        const owner = { ...(named(each.avatar_url) ? { avatar_url: each.avatar_url } : {}), ...(named(each.group_id) ? { group_id: each.group_id } : {}) };
        const scope = speakerScope(owner, each.speaker, each.persona);
        fresh.set(macroScopeKey(scope), { scope, values: new Map(valuesIn(each.values)), about: aboutIn(each.about) });
    }
    let any = false;
    for (const [key, entry] of cachedScopes) {
        const hasRequests = entry.pendingFetches.size > 0;
        entry.pendingFetches = new Map();
        entry.epoch = {};
        const values = fresh.get(key)?.values ?? new Map();
        const about = fresh.get(key)?.about ?? {};
        fresh.delete(key);
        const sameValues = values.size === entry.values.size && [...values].every(([source, value]) => entry.values.has(source) && entry.values.get(source) === value);
        if (!hasRequests && sameValues && JSON.stringify(about) === JSON.stringify(entry.about)) continue;
        entry.values = values;
        entry.about = about;
        entry.version += 1;
        any = true;
    }
    for (const [key, { scope, values, about }] of fresh) {
        cachedScopes.set(key, { scope, values, about, pendingFetches: new Map(), version: 1, epoch: {} });
        any = true;
    }
    if (any) changed();
}

/**
 * Call when the active persona changes. Empties scopes without an explicit `persona` and discards their in-flight
 * requests; they refetch on next render.
 */
export function personaInUseChanged() {
    let any = false;
    for (const entry of cachedScopes.values()) {
        if (named(entry.scope.persona)) continue;
        const hasRequests = entry.pendingFetches.size > 0;
        entry.pendingFetches = new Map();
        entry.epoch = {};
        if (!hasRequests && entry.values.size === 0 && Object.keys(entry.about).length === 0) continue;
        entry.values = new Map();
        entry.about = {};
        entry.version += 1;
        any = true;
    }
    if (any) changed();
}

/**
 * Read view of one scope's cached macro values. Unknown values are fetched, batched per microtask.
 */
export class MacroValues {
    /** @param {() => MacroScope} scope Current scope, including `at`. */
    constructor(scope) {
        this.scope = scope;
    }

    /**
     * @param {string} source
     * @returns {string | null | undefined} Undefined if not cached.
     */
    get(source) {
        return cachedScopes.get(macroScopeKey(this.scope()))?.values.get(source);
    }

    get valueOf() {
        return (/** @type {string} */ source) => this.get(source);
    }

    /**
     * @param {string} name `user` or `char`.
     * @returns {string | undefined} Undefined if not cached.
     */
    about(name) {
        const about = cachedScopes.get(macroScopeKey(this.scope()))?.about[/** @type {'user' | 'char'} */ (name.toLowerCase())];
        return typeof about === 'string' ? about : undefined;
    }

    /**
     * @param {string} name Name macro, e.g. `char` or `group`.
     * @returns {MemberAbout[] | undefined} Undefined if the macro refers to one person or is not cached.
     */
    people(name) {
        const about = cachedScopes.get(macroScopeKey(this.scope()))?.about[/** @type {'char' | 'group'} */ (name.toLowerCase())];
        return Array.isArray(about) ? about : undefined;
    }

    get aboutOf() {
        return (/** @type {string} */ name) => this.about(name);
    }

    /**
     * Like `get`, but starts a fetch if unknown; the listener re-renders when it arrives.
     * @param {string} source
     * @returns {string | null | undefined}
     */
    read(source) {
        const value = this.get(source);
        if (value === undefined) void this.requestMacros([source]);
        return value;
    }

    /** @returns {number} */
    version() {
        return macroValuesVersion(this.scope());
    }

    /**
     * @param {string} text
     * @returns {Promise<boolean>}
     */
    async requestMacrosIn(text) {
        return this.requestMacros(nameMacrosIn(text));
    }

    /**
     * @param {string[]} sources
     * @returns {Promise<boolean>} True if any cached value changed.
     */
    async requestMacros(sources) {
        sources = [...new Set(sources)];
        const scope = this.scope();
        const entry = cachedScope(scope);
        const missing = sources.filter(source => !entry.values.has(source) && !entry.pendingFetches.has(source));
        const waiting = sources.map(source => entry.pendingFetches.get(source)).filter(Boolean);
        let learned = false;
        if (missing.length > 0) {
            const { epoch } = entry;
            const asking = fetchMacroValues(missing, scope).then(({ values, about }) => {
                if (entry.epoch !== epoch) return;
                for (const source of missing) entry.pendingFetches.delete(source);
                learned = learn(entry, missing.map((source, i) => [source, values[i]]), about);
            }, () => {
                // Leave uncached so the next render retries.
                if (entry.epoch === epoch) for (const source of missing) entry.pendingFetches.delete(source);
            });
            for (const source of missing) entry.pendingFetches.set(source, asking);
            waiting.push(asking);
        }
        await Promise.all(waiting);
        return learned;
    }

    /**
     * Refetches the already-cached entries of `macros`, e.g. after an edit that may change them.
     * @param {string[]} macros
     * @returns {Promise<boolean>} True if any value changed.
     */
    async refresh(macros) {
        const scope = this.scope();
        const entry = cachedScopes.get(macroScopeKey(scope));
        const sources = entry ? macros.filter(source => entry.values.has(source)) : [];
        if (!entry || sources.length === 0) return false;
        const { epoch } = entry;
        let fill;
        try {
            fill = await fetchMacroValues(sources, scope);
        } catch {
            return false;
        }
        if (entry.epoch !== epoch) return false;
        return learn(entry, sources.map((source, i) => [source, fill.values[i]]), fill.about);
    }
}
