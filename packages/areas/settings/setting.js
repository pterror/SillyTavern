// Declares settings where code reads them (docs/design/settings.md, Schemas): a module `settings.js` next to a
// setting's main reader exports its declaration, `export const X = setting('<name>', { ...metadata })`, and
// scripts/settings-index.mjs writes settings-index.js, which collects every such module's declarations, in each
// module's order, into the schema (`SETTINGS`), `GROUPS` and `PLACES`. A declaration module imports nothing but this
// one, so the server and the page load it alike (the page by its path in the repository, as the server serves it).
// A name is a setting's whole name; nothing reads meaning from its characters.
//
// Metadata, besides the cascade's own (`default`, `combine`, `order`, `editsAt`):
// - `page`: the paths of the page's settings (upstream's shape) that hold the setting; none for a setting the page
//   doesn't hold as one value;
// - `sections`: the upstream preset kinds whose files hold the setting (`preset.openai`, `template.instruct`, `theme`...);
//   `file` the key that holds it in such a file, for a setting one kind's files hold under a key of their own;
// - `family`: the API family a preset's setting is for: `cc`, `textgen`, `novel` or `kobold`; `worldInfo` for lorebooks;
// - `connection`: which part of the connection (public/scripts/connection-settings.js maps them to the page's paths):
//   `type`, `mode`, `url`, `model`, `secret` or a type's `option`; `pageDefaults` the default of each page path
//   that has one of its own (a type's model);
// - `regex`: the scope of the regex scripts a setting lists: `global`, `scoped` or `preset`;
// - `sources`: the chat completion sources that use the setting, all when absent; `textgen` the text completion
//   backends (`only` those, or all `except` those); `api` the APIs (`main_api`) that use it;
// - `samplers`: the samplers (`sampler_select`) whose being shown shows the setting;
// - `css`: the stylesheet's variable the setting sets, which takes its default from here;
// - `view: true`: how the page is shown (a panel open, a list's page size, filters and sorts), stated where it is edited
//   (`editsAt: 'first'`: the tab, unless an order says otherwise); `copied: false`: a tab opened from another
//   doesn't take over its statement of the setting;
// - `category`: what a generation setting is about: `length` (the context and response sizes), `streaming`, `replies`
//   (how many are asked for), `sampling`, `seed`, `request` (what else the request asks of the model), `prompt` (a
//   text put in the prompt), `prefill`, `constraint` (grammars, schemas and banned tokens), `guidance` (CFG), and
//   `activation` for lorebook entries'; `subject`: what else a setting is about: `background`, `persona`;
// - how a field shows the setting: `label` (`i18n` its translation key), `kind` (`range`, `number`, `checkbox`,
//   `select`, `choice`, `text` or `json`), `min`, `max` and `step`, `whole` (whole numbers only), `limits` (the
//   context's or response's range, which an unlock widens), `options` (`{ value, label, i18n?, description? }`) and
//   `inputs` (a choice's radio elements), `tip` and `description` (`tipI18n`, `descriptionI18n`), `hints` (texts shown
//   for some chat completion `sources`, or all `except` those), `link`, `placeholder`, `rows`, `inputName`,
//   `monospace`, `maximize` (an editor button), `restore` (a button putting the default back), `display` (a choice's
//   chosen label), `excludes` (a setting a value but 0 of this one sets to 0), `group` (a `group` declaration's id),
//   and the ids of its elements, the page's scripts and stylesheets find them by: `element`, `block`, `counter`.
// A place (`place`) shows the settings with a field its predicate covers, in the order settings-index.js lists them:
// its modules by path, each module's declarations in its order.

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
 * A setting, by its whole name, with its metadata.
 * @param {string} name
 * @param {SettingData} schema
 * @returns {SettingDeclaration}
 */
export const setting = (name, schema) => Object.freeze({ kind: /** @type {const} */ ('setting'), name, schema });

/**
 * A setting's value in a record of values by setting name: the settings as they resolve, or as a change states them.
 * @template T
 * @param {SettingDeclaration} declaration
 * @param {Readonly<Record<string, T>>} values
 * @returns {T | undefined}
 */
export const read = (declaration, values) => values[declaration.name];

/**
 * How a place's settings that share a `group` are drawn together: a group's `label` heads them (`tip` and `link`
 * beside it), `drawer: true` folds them away, `parent` draws the group inside another. A group's id is the element's.
 * @param {string} id
 * @param {GroupData} data
 * @returns {GroupDeclaration}
 */
export const group = (id, data) => Object.freeze({ kind: /** @type {const} */ ('group'), id, data });

/**
 * A place of the interface, showing the settings its predicate (docs/design/settings.md, Statements) covers, as their
 * metadata resolves.
 * @param {string} id
 * @param {Predicate} predicate
 * @returns {PlaceDeclaration}
 */
export const place = (id, predicate) => Object.freeze({ kind: /** @type {const} */ ('place'), id, predicate });

/**
 * The schema, groups and places the declarations make, in their order. A module's export may be a list of them.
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
        if (Object.hasOwn(into, key)) throw new Error(`The ${declaration.kind} ${key} is declared twice.`);
        /** @type {Record<string, unknown>} */ (into)[key] = value;
    }
    return { SETTINGS: Object.freeze(settings), GROUPS: Object.freeze(groups), PLACES: Object.freeze(places) };
}
