import path from 'node:path';

/**
 * Settings whose order, switches or metadata don't converge (`Order.cycle`), with the statements causing it.
 * @typedef {object} Cycle
 * @property {string[]} settings
 * @property {{ level: string, at: number, statement: import('./settings-cascade.js').Statement }[]} statements
 */

/**
 * @typedef {object} OpenSettingsDocument
 * @property {Record<string, any>} settings
 * @property {(next: Record<string, any>, options?: { upstream?: boolean }) => Promise<void>} replace
 *   `upstream`: `next` is in upstream format and goes through the importer
 * @property {() => Promise<void>} reset restores the shipped (upstream) defaults
 * @property {() => import('./settings-model/settings-compat.js').UserModel} model
 * @property {(context: import('./settings-document.js').SettingsView) => Record<string, any>} settingsFor
 * @property {(context: import('./settings-document.js').SettingsView, range?: { from: string, to: string }) => { settings: Record<string, any>, sources: Record<string, string>, values: Record<string, unknown>, valueSources: Record<string, string>, connection: import('../packages/features/settings/model-limits.ts').LimitedConnection }} view
 *   `settings` and `sources` by page path; `values` and `valueSources` by setting name; `connection`: the resolved
 *   connection the model limits are based on
 * @property {(context: { session?: string | null, device?: string | null, tree?: string | null, nodeId?: string | null, avatar?: string | null, groupId?: string | null, world?: bigint | null }) => Promise<import('./settings-cascade.js').Place[]>} placesOf
 *   non-user places for a request; without `tree` the session's line is used; `world` overrides the line's world
 * @property {(places: import('./settings-cascade.js').Place[], names: string[], set?: import('./settings-cascade.js').Predicate) => Record<string, Answer>} resolve
 *   resolves `names` plus every stated setting matched by `set`, at `places` and the user place
 * @property {(places: import('./settings-cascade.js').Place[], name: string, value: unknown, options: StateOptions) => Promise<Answer>} state
 *   sets the value (undefined deletes the statement) at the given level/place, else where `editField` puts it;
 *   returns the new resolution
 * @property {(place: { level: string, id?: string }, change: import('./settings-places.js').PlaceChange, options: { actor: import('./world-info-engine.js').Actor | null, line?: { tree: bigint, at: string | null } | null, userAgent?: string }) => Promise<void>} statePlace
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, saved: Record<string, any>) => Promise<void>} saveIn
 * @property {(context: import('./settings-document.js').WriteContext) => Promise<{ level: string, name: string | null, on?: boolean }[]>} levelsOf
 *   levels broadest first; presets appear as `preset:<key>` with the preset name and `on` if enabled; device levels
 *   carry the device record's name
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, path: string) => Promise<import('./settings-document.js').Route>} route
 *   target of a write: the range's top level, else the next lower level that can hold it
 * @property {(context: import('./settings-document.js').WriteContext, level: string) => Promise<import('./settings-cascade.js').Statement[] | null>} statementsAt
 *   statements at `level`; null if the context has no such level
 * @property {(context: import('./settings-document.js').WriteContext, level: string) => Promise<import('./settings-cascade.js').Statement[] | null>} listAt
 *   list an edit at `level` changes: as `statementsAt`, except at chat level it's the line's own (message or root)
 * @property {(context: import('./settings-document.js').WriteContext, level: string, change: import('./settings-places.js').PlaceChange) => Promise<string | null>} editAt
 *   edits `listAt`'s list; returns a refusal reason or null
 * @property {(context: import('./settings-document.js').WriteContext, places: Readonly<Record<string, unknown>>) => Promise<{ members: Record<string, string[]>, touching: Record<string, string[]>, metaOf: (name: string) => Record<string, unknown>, cycles: Cycle[] }>} interfaceOf
 *   `members`: settings each predicate (by place id) covers under the context's metadata; `metaOf`: per-setting
 *   metadata; `touching`: places each level's statements touch; `cycles`: settings whose order doesn't converge
 * @property {(context: import('./settings-document.js').SettingsView, range: { from: string, to: string }, paths: string[], except?: string[]) => string[]} presetsGiving
 *   names of presets in range, closest first, that set a value at or under `paths` but not under `except`
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, key: string, on: boolean, options?: { show?: boolean }) => Promise<string | null>} switchAt
 *   enables/disables the preset at the range's top level; returns a refusal or null. `show`: also delete that level's
 *   statements of the preset's settings so the preset's values show
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, path: string, value: unknown) => Promise<string | null>} writeAt
 * @property {(context: import('./settings-document.js').WriteContext, range: { from: string, to: string }, entries: [string, unknown][]) => Promise<string | null>} writeAll
 *   writes each entry per `route`, all-or-nothing; returns a refusal or null
 * @property {(holder: string, change: import('./settings-places.js').PlaceChange) => Promise<boolean>} writeLevel
 *   edits a character or group level; false if skipped because `change.unless` held
 * @property {() => import('./settings-model/presets.js').Preset[]} presets
 * @property {(change: { put?: import('./settings-model/presets.js').Preset[], delete?: string[] }) => Promise<void>} writePresets
 *   upserts whole presets by key and deletes keys in `delete`
 * @property {(change: { set?: { avatar: string, record: Record<string, unknown> }[], delete?: string[] }, actor: import('./world-info-engine.js').Actor | null) => Promise<void>} writePersonas
 *   upserts persona records by avatar and deletes avatars in `delete`
 * @property {() => Record<string, unknown>[]} servers server history in upstream format: `label` (connection kind),
 *   `url`, `lastConnection`
 * @property {(label: string, url: string) => Promise<void>} serverConnected records a connection made now
 * @property {<T extends { choosers: BookChooser[] }>(change: () => Promise<T>) => Promise<T & { settings: Record<string, unknown> }>} booksChanged
 */

/**
 * @typedef {{ owner: bigint, slot: number, type: number | null, key: string | null }} BookChooser
 */

/**
 * @typedef {object} Answer
 * @property {unknown} value
 * @property {string} level supplying level, `default`, or `none`
 * @property {string} [place] place id within the level
 * @property {'override' | 'default' | 'none'} from
 * @property {string[][]} [cycle] repeating orders, when the order doesn't converge
 */

/**
 * @typedef {object} StateOptions
 * @property {string} [level]
 * @property {string} [place]
 * @property {import('./world-info-engine.js').Actor | null} actor
 * @property {{ tree: bigint, at: string | null } | null} line tab's line; chat-level statements go on its message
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
