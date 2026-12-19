// Setting declarations live next to the code that reads them (docs/design/settings.md, Schemas). A `settings.js`
// module exports `export const X = setting('<name>', { ...metadata })`; scripts/settings-index.mjs generates
// settings-index.js, collecting all such modules (by path, declarations in module order) into `SETTINGS`, `GROUPS` and
// `PLACES`. Declaration modules import only this file, so the server and the page (by repository path, as the server
// serves it) can both load them. Setting names are opaque: no code parses them.
//
// Metadata keys besides the cascade's own (`default`, `combine`, `order`, `editsAt`):
// - `page`: paths in the page's settings object (upstream's shape) holding the setting; omitted if the page doesn't
//   hold it as one value.
// - `sections`: upstream preset kinds whose files hold the setting, e.g. `preset.openai`, `template.instruct`, `theme`.
//   `file`: the key holding it in those files, for a setting one kind stores under a key of its own.
// - `family`: API family of a preset setting: `cc`, `textgen`, `novel` or `kobold`; `worldInfo` for lorebooks.
// - `connection`: connection part (`type`, `mode`, `url`, `model`, `secret`, or a type's `option`), mapped to page
//   paths by public/scripts/connection-settings.js. `pageDefaults`: per-path defaults where a path has its own (a
//   type's model).
// - `regex`: scope of the regex scripts the setting lists: `global`, `scoped` or `preset`.
// - `sources`: chat completion sources using the setting (all if absent). `textgen`: text completion backends (`only`
//   or `except`). `api`: `main_api` values using it.
// - `samplers`: `sampler_select` entries; the setting shows only if one of them is shown.
// - `css`: CSS variable the setting sets; the variable's default comes from here.
// - `view: true`: page view state (open panels, page size, filters, sorts), stated where edited (`editsAt: 'first'`:
//   the tab, unless an order overrides). `copied: false`: a tab opened from another doesn't inherit this statement.
// - `category` (generation settings): `length` (context and response size), `streaming`, `replies` (count requested),
//   `sampling`, `seed`, `request` (other request parameters), `prompt` (text inserted into the prompt), `prefill`,
//   `constraint` (grammars, schemas, banned tokens), `guidance` (CFG), or `activation` (lorebook entries).
//   `subject`: other topic: `background`, `persona`.
// - Field presentation: `label` (`i18n` key), `kind` (`range`, `number`, `checkbox`, `select`, `choice`, `text` or
//   `json`), `min`, `max`, `step`, `whole` (integers only), `limits` (`context` or `response` range, widened by the
//   unlock), `options` (`{ value, label, i18n?, description? }`), `inputs` (a choice's radio elements), `tip` and
//   `description` (`tipI18n`, `descriptionI18n`), `hints` (text for some chat completion `sources`, or all `except`
//   them), `link`, `placeholder`, `rows`, `inputName`, `monospace`, `maximize` (editor button), `restore` (reset
//   button), `display` (a choice's selected label), `excludes` (setting forced to 0 when this one is set nonzero),
//   `group` (a `group` declaration's id), and element ids used by page scripts and stylesheets: `element`, `block`,
//   `counter`.
// A `place` shows every setting with a field that its predicate matches, in settings-index.js order.

/** @typedef {import('./settings-index.js').SettingData} SettingData */
/** @typedef {import('./settings-index.js').GroupData} GroupData */
/** @typedef {import('./settings-index.js').Predicate} Predicate */

/**
 * @typedef {{ readonly kind: 'setting', readonly name: string, readonly schema: SettingData }} SettingDeclaration
 * @typedef {{ readonly kind: 'group', readonly id: string, readonly data: GroupData }} GroupDeclaration
 * @typedef {{ readonly kind: 'place', readonly id: string, readonly predicate: Predicate }} PlaceDeclaration
 * @typedef {SettingDeclaration | GroupDeclaration | PlaceDeclaration} Declaration
 */

/**
 * @param {string} name
 * @param {SettingData} schema
 * @returns {SettingDeclaration}
 */
export const setting = (name, schema) => Object.freeze({ kind: /** @type {const} */ ('setting'), name, schema });

/**
 * `values`: by setting name, e.g. resolved settings or a change.
 * @template T
 * @param {SettingDeclaration} declaration
 * @param {Readonly<Record<string, T>>} values
 * @returns {T | undefined}
 */
export const read = (declaration, values) => values[declaration.name];

/**
 * Groups a place's settings that share a `group`. `label` is the heading (with `tip` and `link`), `drawer: true` makes
 * it collapsible, `parent` nests it in another group. `id` is also the element id.
 * @param {string} id
 * @param {GroupData} data
 * @returns {GroupDeclaration}
 */
export const group = (id, data) => Object.freeze({ kind: /** @type {const} */ ('group'), id, data });

/**
 * UI location showing the settings whose resolved metadata matches `predicate` (docs/design/settings.md, Statements).
 * @param {string} id
 * @param {Predicate} predicate
 * @returns {PlaceDeclaration}
 */
export const place = (id, predicate) => Object.freeze({ kind: /** @type {const} */ ('place'), id, predicate });

/**
 * Builds `SETTINGS`, `GROUPS` and `PLACES` in declaration order. An entry may be an array of declarations.
 * @throws on a duplicate setting name, group id or place id.
 * @param {readonly (Declaration | readonly Declaration[])[]} declarations
 */
export function collect(declarations) {
    /** @type {Record<string, SettingData>} */
    const settings = {};
    /** @type {Record<string, GroupData>} */
    const groups = {};
    /** @type {Record<string, Predicate>} */
    const places = {};
    for (const declaration of declarations.flat()) {
        const [into, key, value] =
            declaration.kind === 'setting'
                ? [settings, declaration.name, declaration.schema]
                : declaration.kind === 'group'
                  ? [groups, declaration.id, declaration.data]
                  : [places, declaration.id, declaration.predicate];
        if (Object.hasOwn(into, key)) throw new Error(`duplicate ${declaration.kind}: ${key}`);
        /** @type {Record<string, unknown>} */ (into)[key] = value;
    }
    return { SETTINGS: Object.freeze(settings), GROUPS: Object.freeze(groups), PLACES: Object.freeze(places) };
}
