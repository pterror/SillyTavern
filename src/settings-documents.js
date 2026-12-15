import path from 'node:path';

/**
 * Settings whose order, switches or metadata don't settle (`orderOf`'s cycle), with the statements that make it so:
 * each at its level and index there.
 * @typedef {object} Cycle
 * @property {string[]} settings
 * @property {{ level: string, at: number, statement: import('./settings-cascade.js').Statement }[]} statements
 */

/**
 * @typedef {object} OpenSettingsDocument
 * @property {Record<string, any>} settings
 * @property {(next: Record<string, any>, options?: { upstream?: boolean }) => Promise<void>} replace
 *   `upstream`: the settings are upstream's, read through its importer; else they are the app's own
 * @property {() => Promise<void>} reset to the shipped settings, which are upstream's
 * @property {() => import('./settings-model/settings-compat.js').UserModel} model
 * @property {(context: import('./settings-document.js').SettingsView) => Record<string, any>} settingsFor
 * @property {(context: import('./settings-document.js').SettingsView, range?: { from: string, to: string }) => { settings: Record<string, any>, sources: Record<string, string>, connection: import('../packages/areas/settings/model-limits.ts').LimitedConnection }} view
 *   `connection`: what of the connection, as the settings resolve, their limits follow
 * @property {(context: { session?: string | null, device?: string | null, tree?: string | null, nodeId?: string | null, avatar?: string | null, groupId?: string | null, world?: bigint | null }) => Promise<import('./settings-cascade.js').Place[]>} placesOf
 *   the places a request reads, besides the user's; with no tree, the tab's line is the session's; `world`, the world
 *   of the settings' subject when it isn't the line's
 * @property {(places: import('./settings-cascade.js').Place[], names: string[], set?: import('./settings-cascade.js').Predicate) => Record<string, Answer>} resolve
 *   the settings named, and every setting stated whose metadata `set` covers, at the places given and the user's
 * @property {(places: import('./settings-cascade.js').Place[], name: string, value: unknown, options: StateOptions) => Promise<Answer>} state
 *   states a value (undefined: takes the statement back) at the level and place given, else where the cascade edits it;
 *   answers the setting as it now resolves
 * @property {(place: { level: string, id?: string }, change: import('./settings-places.js').PlaceChange, options: { actor: import('./world-info-engine.js').Actor | null, line?: { tree: bigint, at: string | null } | null, userAgent?: string }) => Promise<void>} statePlace
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, saved: Record<string, any>) => Promise<void>} saveIn
 * @property {(context: import('./settings-document.js').WriteContext) => Promise<{ level: string, name: string | null, on?: boolean }[]>} levelsOf
 *   the settings levels the context has, broadest first: each preset is one, `preset:<key>`, named as the preset, `on`
 *   when the context reads it; `name`: else the device's, when it has a record
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, path: string) => Promise<import('./settings-document.js').Route>} route
 *   where a write of the setting goes: to the range's top level the context has, else the next one down that holds it
 * @property {(context: import('./settings-document.js').WriteContext, level: string) => Promise<import('./settings-cascade.js').Statement[] | null>} statementsAt
 *   the statements the level the context has makes, null when the context hasn't it
 * @property {(context: import('./settings-document.js').WriteContext, level: string) => Promise<import('./settings-cascade.js').Statement[] | null>} listAt
 *   the list of statements a change at the level edits: `statementsAt`'s, but at the chat level its line's own
 *   (the message's, or the root's)
 * @property {(context: import('./settings-document.js').WriteContext, level: string, change: import('./settings-places.js').PlaceChange) => Promise<string | null>} editAt
 *   changes the list of the level the context has (`listAt`'s); answers why not, or null
 * @property {(context: import('./settings-document.js').WriteContext, places: Readonly<Record<string, unknown>>) => Promise<{ members: Record<string, string[]>, touching: Record<string, string[]>, metaOf: (name: string) => Record<string, unknown>, cycles: Cycle[] }>} interfaceOf
 *   for the places' predicates, by id: the settings each covers as their metadata resolves for the context, every
 *   setting's metadata, the places each level's statements touch, and the settings whose order doesn't settle
 * @property {(context: import('./settings-document.js').SettingsView, range: { from: string, to: string }, paths: string[], except?: string[]) => string[]} presetsGiving
 *   the names of the presets read within the range, closest first, that give a value at or under any of the page's
 *   paths, but for those at or under `except`
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, key: string, on: boolean, options?: { show?: boolean }) => Promise<string | null>} switchAt
 *   switches the preset on or off at the range's top level; answers why not, or null. `show`: that level's own
 *   statements of the settings the preset states are taken back, so its values show
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, path: string, value: unknown) => Promise<string | null>} writeAt
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, entries: [string, unknown][]) => Promise<string | null>} writeAll
 *   writes each entry where `route` sends it, or none when one has no place to go; answers why, or null
 * @property {(holder: string, change: import('./settings-places.js').PlaceChange) => Promise<boolean>} writeLevel
 *   changes the statements of a character's or a group's level; answers whether it did (not when `change.unless` held)
 * @property {() => import('./settings-model/presets.js').Preset[]} presets
 * @property {(change: { put?: import('./settings-model/presets.js').Preset[], delete?: string[] }) => Promise<void>} writePresets
 *   stores each preset given whole, by its key, and deletes the presets named
 * @property {(change: { set?: { avatar: string, record: Record<string, unknown> }[], delete?: string[] }, actor: import('./world-info-engine.js').Actor | null) => Promise<void>} writePersonas
 * @property {() => Record<string, unknown>[]} servers the server history, as upstream's settings list it: each entry's
 *   `label` (the connection's kind), `url` and `lastConnection`
 * @property {(label: string, url: string) => Promise<void>} serverConnected records a connection to the server now
 *   sets each persona's record given, by its avatar, and deletes the personas named
 * @property {<T extends { choosers: BookChooser[] }>(change: () => Promise<T>) => Promise<T & { settings: Record<string, unknown> }>} booksChanged
 */

/**
 * @typedef {{ owner: bigint, slot: number, type: number | null, key: string | null }} BookChooser
 */

/**
 * @typedef {object} Answer
 * @property {unknown} value
 * @property {string} level the level that supplied it, `default`, or `none`
 * @property {string} [place] which place of the level
 * @property {'override' | 'default' | 'none'} from
 * @property {string[][]} [cycle] the orders that repeat, when the setting's order is not a fixed point
 */

/**
 * @typedef {object} StateOptions
 * @property {string} [level]
 * @property {string} [place]
 * @property {import('./world-info-engine.js').Actor | null} actor
 * @property {{ tree: bigint, at: string | null } | null} line the tab's line: a chat statement is made at its message
 * @property {string} [userAgent]
 * @property {string | null} session
 * @property {string | null} device
 * @property {string | null} avatar
 * @property {string | null} groupId
 */

/** @type {Map<string, OpenSettingsDocument>} */
const documents = new Map();

/**
 * @param {{ root: string }} directories
 */
function keyOf(directories) {
    return path.resolve(directories.root);
}

/**
 * @param {{ root: string }} directories
 * @returns {OpenSettingsDocument | undefined}
 */
export function settingsDocumentOf(directories) {
    return typeof directories?.root === 'string' ? documents.get(keyOf(directories)) : undefined;
}

/**
 * @param {{ root: string }} directories
 * @param {OpenSettingsDocument | undefined} document
 */
export function setSettingsDocument(directories, document) {
    if (document) documents.set(keyOf(directories), document);
    else documents.delete(keyOf(directories));
}
