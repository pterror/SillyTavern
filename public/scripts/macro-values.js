import { getRequestHeaders } from './request-headers.js';
import { nameMacrosIn } from './name-macros.js';

/**
 * @typedef {{ keys: Record<string, any>, expectedHashes: Record<string, number> }} SettingsChanges
 * @typedef {object} SettingsCarrier the page's settings changes the server hasn't been sent, which a request for values
 *   carries so the values are filled in from the settings as the page has them
 * @property {() => SettingsChanges | undefined} take
 * @property {(macroFill: any, sent: Record<string, any>) => Promise<void>} saved
 * @property {(conflictingKeys?: string[]) => Promise<void>} conflicted
 * @property {(changes: SettingsChanges) => void} returned
 */

/** @type {SettingsCarrier} */
let settingsCarrier = { take: () => undefined, saved: async () => {}, conflicted: async () => {}, returned: () => {} };

/**
 * @param {SettingsCarrier} carrier
 */
export function setSettingsCarrier(carrier) {
    settingsCarrier = carrier;
}

/**
 * @param {Response} response
 * @returns {any} the answer to the settings changes a request carried, which the server names in a header
 */
function settingsSavedOf(response) {
    const header = response.headers.get('X-ST-Settings-Saved');
    if (!header) return null;
    try {
        return JSON.parse(decodeURIComponent(header));
    } catch {
        return null;
    }
}

/**
 * @typedef {object} MacroScope
 * @property {string} [avatar_url]
 * @property {string} [group_id]
 * @property {string | null} [at]
 * @property {string} [name2]
 * @property {string} [persona] the persona the texts were written with; none for the one the chat is with now
 */

/**
 * What the people the name macros' pills show say about themselves on their cards: the persona; the character, or each
 * of the group's members where `{{char}}` names a group; and each of the group's members
 * @typedef {{ avatar: string, name: string, about: string }} MemberAbout
 * @typedef {{ user?: string, char?: string | MemberAbout[], group?: MemberAbout[] }} MentionAbout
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
    const changes = settingsCarrier.take();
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
            if (saved) await settingsCarrier.saved(saved, changes.keys);
            else if (macroFill?.settings_not_saved) await settingsCarrier.conflicted(macroFill.conflictingKeys ?? undefined);
            else settingsCarrier.returned(changes);
        }
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const values = macroFill?.values;
        if (!Array.isArray(values)) throw new Error('The answer carries no values');
        return { values: macros.map((_, i) => (typeof values[i] === 'string' ? values[i] : null)), about: aboutIn(macroFill.about) };
    } catch (error) {
        if (changes && !response) settingsCarrier.returned(changes);
        console.error('Could not fill in macros:', error);
        throw error;
    }
}

/**
 * @param {string[]} macros
 * @param {MacroScope} scope
 * @returns {Promise<MacroFill>} each name macro's value, null for anything else, with what the mentions among them
 *   say; rejected when there is no answer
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
 * The values of a scope's macros: what every text drawn in the scope (a message, its editor, an alternative, a preview,
 * the chat box) draws its macros with
 * @typedef {object} CachedScope
 * @property {MacroScope} scope as it was last asked with
 * @property {Map<string, string | null>} values each macro's value, by its source; null for anything but a name macro
 * @property {MentionAbout} about what the mentions say
 * @property {Map<string, Promise<void>>} pendingFetches the macros asked for and not answered yet
 * @property {number} version how many times its values changed, for setups to tell drawings with older values
 * @property {object} epoch what an answer to a question must still be asked under to be taken
 */

/**
 * The page's values of macros, by scope. A scope is the chat or card the values are filled in from, the speaker
 * (`name2`, none for the person) and the persona (none for the chat's now); where the chat is read up to (`at`) is the
 * latest when asked, not part of the scope.
 * @type {Map<string, CachedScope>}
 */
const cachedScopes = new Map();

/** @type {() => void} */
let heard = () => {};
let hearing = false;

/**
 * @param {() => void} listener hears, once after a run of changes, that the values of some scope changed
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
 * Says the chat the page's texts are drawn in changed: every text is drawn again in the scope it is in now, and asks for
 * the values it lacks there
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
 * @returns {number} how many times the scope's values changed: a drawing made with an older number is drawn again
 */
function macroValuesVersion(scope) {
    return cachedScopes.get(macroScopeKey(scope))?.version ?? 0;
}

/**
 * @typedef {{ speaker: string | null, persona?: string, values: Record<string, string | null>, about?: MentionAbout }} ScopeValues
 *   the values of the name macros a speaker's texts draw, as an answer carries them: for the person when the speaker is
 *   null, written with the persona, or with the chat's now when none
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
 * Takes the values of macros an answer carries, for the chat or card it answers about
 * @param {MacroScope} owner the chat or card: `avatar_url` or `group_id`
 * @param {unknown} scopeValues the answer's `ScopeValues` list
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
 * Takes the values of name macros a text in a scope came with
 * @param {MacroScope} scope
 * @param {unknown} values each macro's source to its value
 * @param {unknown} [about] what the mentions among them say
 */
export function takeScopeMacroValues(scope, values, about) {
    const taken = valuesIn(values);
    if (taken.length) learn(cachedScope(scope), taken, aboutIn(about));
}

/**
 * @typedef {{ avatar_url?: string, group_id?: string, speaker: string | null, persona?: string }} CachedScopeName a scope
 *   as a request names it: its chat or card, none for neither, its speaker and its persona
 */

/**
 * The macros the page holds values of, by scope, for an action that may change every value to be answered with their
 * values now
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
 * The macros the page holds values of for the person in any chat or card, for opening a chat to be answered with their
 * values in it: what texts drawn for the open chat, not one speaker's, draw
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
 * Takes an answer to an action that may have changed every value, carrying the values of every macro the page held
 * (`cachedMacroSources`): they replace the page's, and a scope's the answer has none of are dropped, to be asked for
 * again where they are drawn. A question asked before is answered into nothing, and the texts of its scope drawn again,
 * to ask it again.
 * @param {unknown} scopeValues the answer's list: each scope's name (`CachedScopeName`) with its `values`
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
 * Says the persona in use changed: the values of the scopes that name no persona, which are filled in with the chat's
 * now, are dropped, to be asked for again where they are drawn. A question asked before is answered into nothing.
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
 * A scope's macros' values, as every text drawn in it reads them. One asked for that isn't known is asked of the server
 * with the others asked for in the same moment.
 */
export class MacroValues {
    /** @param {() => MacroScope} scope the scope as it is now, `at` included */
    constructor(scope) {
        this.scope = scope;
    }

    /**
     * @param {string} source
     * @returns {string | null | undefined} undefined while it isn't known
     */
    get(source) {
        return cachedScopes.get(macroScopeKey(this.scope()))?.values.get(source);
    }

    get valueOf() {
        return (/** @type {string} */ source) => this.get(source);
    }

    /**
     * @param {string} name a mention's macro name: `user` or `char`
     * @returns {string | undefined} what the mention says; undefined while it isn't known
     */
    about(name) {
        const about = cachedScopes.get(macroScopeKey(this.scope()))?.about[/** @type {'user' | 'char'} */ (name.toLowerCase())];
        return typeof about === 'string' ? about : undefined;
    }

    /**
     * @param {string} name a name macro's name
     * @returns {MemberAbout[] | undefined} the group's members with what their cards say, where the macro names a group;
     *   undefined where it names one person, or while it isn't known
     */
    people(name) {
        const about = cachedScopes.get(macroScopeKey(this.scope()))?.about[/** @type {'char' | 'group'} */ (name.toLowerCase())];
        return Array.isArray(about) ? about : undefined;
    }

    get aboutOf() {
        return (/** @type {string} */ name) => this.about(name);
    }

    /**
     * The value of a macro a text being drawn shows: one not known is asked for, and the text drawn again when it comes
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
     * @returns {Promise<boolean>} whether values were learned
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
                // Left unknown, so the next text that draws one asks again.
                if (entry.epoch === epoch) for (const source of missing) entry.pendingFetches.delete(source);
            });
            for (const source of missing) entry.pendingFetches.set(source, asking);
            waiting.push(asking);
        }
        await Promise.all(waiting);
        return learned;
    }

    /**
     * Asks for the values held of some macros again, since an edit may have changed them
     * @param {string[]} macros the macros
     * @returns {Promise<boolean>} whether any changed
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
