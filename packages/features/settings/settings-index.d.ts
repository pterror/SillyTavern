// Types for settings-index.js, which scripts/settings-index.mjs generates as plain JavaScript so the page can load it
// unbundled, and for the declarations in setting.js.

// On-screen text. Only the `text` tag setting.js re-exports makes one.
import type { Text } from '@st/protocol/text';
export type { Text };

// Pages: setting.js PAGE_TAGS. A setting's first tag. Headings: setting.js TAGS.
import type { PageTag } from './page-tags.js';
export type { PageTag };

// Sections within pages. A section tag may appear on more than one page; a page's section is the pair.
export type SectionTag =
    | 'service'
    | 'model-list'
    | 'length'
    | 'streaming'
    | 'sampling'
    | 'dry'
    | 'xtc'
    | 'mirostat'
    | 'dynamic-temperature'
    | 'smoothing'
    | 'adaptive-p'
    | 'beam-search'
    | 'contrastive-search'
    | 'sampler-order'
    | 'constraints'
    | 'logit-bias'
    | 'guidance'
    | 'reasoning'
    | 'tools'
    | 'media'
    | 'request'
    | 'system-prompt'
    | 'prompt-list'
    | 'utility-prompts'
    | 'examples'
    | 'instruct'
    | 'context-template'
    | 'lorebook-scan'
    | 'lorebook-budget'
    | 'lorebook-recursion'
    | 'auto-swipe'
    | 'sounds'
    | 'editing'
    | 'colors'
    | 'layout'
    | 'custom-css';

export type Tag = PageTag | SectionTag;

// Connection types: the keys of public/scripts/connection-settings.js CONNECTION_TYPES, which is typed against this.
export type ConnectionType =
    | 'openai'
    | 'claude'
    | 'openrouter'
    | 'ai21'
    | 'mistralai'
    | 'cohere'
    | 'perplexity'
    | 'groq'
    | 'chutes'
    | 'siliconflow'
    | 'minimax'
    | 'electronhub'
    | 'nanogpt'
    | 'deepseek'
    | 'aimlapi'
    | 'xai'
    | 'pollinations'
    | 'moonshot'
    | 'fireworks'
    | 'cometapi'
    | 'google_ai_studio'
    | 'vertexai'
    | 'zai'
    | 'workers_ai'
    | 'azure_openai'
    | 'mancer'
    | 'togetherai'
    | 'infermaticai'
    | 'ollama'
    | 'vllm'
    | 'aphrodite'
    | 'dreamgen'
    | 'tabby'
    | 'llamacpp'
    | 'text_generation_webui'
    | 'featherless'
    | 'huggingface'
    | 'openai_compatible'
    | 'kobold'
    | 'novel'
    | 'horde';

// What a setting applies to: the connection type, except that the `kobold` type is `koboldcpp` while its server was
// last detected as KoboldCpp (src/backend-status.js `koboldCppAt`); `kobold` is then KoboldAI's own API.
export type Backend = ConnectionType | 'koboldcpp';

// Completion mode of a connection (connection-settings.js `modeOf`).
export type Mode = 'chat' | 'text';

// `backends`: the backends the option is offered for; all of the setting's if absent. Every option stays a valid
// value everywhere, so a stored value survives a change of backend. `group`: the heading it is listed under; options of
// one group are declared together.
export type Option = {
    readonly value: string | number;
    readonly label: Text;
    readonly help?: Text;
    readonly backends?: readonly Backend[];
    readonly group?: Text;
};

// A page link shown under a setting (`link` in setting.js), for `backends` only if given.
export type Link = { readonly label: Text; readonly url: string; readonly backends?: readonly Backend[] };

// Lists a `pick` chooses from, filled at run time.
export type Source =
    | 'models'
    | 'secrets'
    | 'characters'
    | 'personas'
    | 'backgrounds'
    | 'lorebooks'
    | 'tokenizers'
    | 'openrouter-providers'
    | 'openrouter-quantizations'
    | 'nanogpt-providers'
    | 'horde-models';

// Settings whose value only a dedicated editor can change.
export type Editor =
    | 'prompts'
    | 'prompt-order'
    | 'sampler-order'
    | 'sampler-select'
    | 'logit-bias'
    | 'regex-scripts'
    | 'keybindings'
    | 'toolbar'
    | 'macro-colors'
    | 'auto-continue';

// `range`: a bounded number; `limit` widens `max` to the context or response limit, which the unlock raises.
// `number`: whole if `step` is. `text`: one line. `prompt`: text sent to the model, may hold macros. `code`: `json`
// stores the parsed value, the others a string; `tokens` is one banned token or string per line. `list`: short texts.
// `pick`: one entry of `from`, or several if `many`.
export type Control =
    | {
          readonly kind: 'range';
          readonly min: number;
          readonly max: number;
          readonly step: number;
          readonly limit?: 'context' | 'response';
      }
    | { readonly kind: 'number'; readonly min: number; readonly max?: number; readonly step: number }
    | { readonly kind: 'toggle' }
    | { readonly kind: 'choice'; readonly options: readonly Option[] }
    | { readonly kind: 'text' }
    | { readonly kind: 'prompt' }
    | { readonly kind: 'code'; readonly language: 'json' | 'css' | 'grammar' | 'yaml' | 'tokens' }
    | { readonly kind: 'color' }
    | { readonly kind: 'list' }
    | { readonly kind: 'pick'; readonly from: Source; readonly many: boolean; readonly slot?: string }
    | { readonly kind: 'editor'; readonly of: Editor };

export type ControlKind = Control['kind'];

// Read by the cascade (src/settings-cascade.js `Schema`) and the connection mapping.
// - `editsAt: 'first'`: an edit is stated at the first level of the setting's order (the tab, unless an order
//   overrides) rather than at `user`. `copied: false`: a tab opened from another doesn't inherit the statement.
// - `defaultFrom`: setting whose value is the default when none is stated.
// - `connection`: connection part (`type`, `mode`, `url`, `model`, `secret`, or a type's `option`), mapped to page
//   paths by public/scripts/connection-settings.js.
// - `excludes`: setting set to 0 in the same write whenever this one is set nonzero.
type Cascade = {
    readonly default?: unknown;
    readonly combine?: 'first' | 'merge' | 'union' | 'all';
    readonly editsAt?: 'user' | 'first';
    readonly copied?: false;
    readonly defaultFrom?: string;
    readonly connection?: 'type' | 'mode' | 'url' | 'model' | 'secret' | 'option';
    readonly excludes?: string;
};

// A setting pages show. `tags`: its page, then its sections. `backends`, `mode`: where it applies; all if absent.
// `token`: the CSS custom property the composition root sets on the document to the value resolved for the chat tab,
// a number followed by `tokenUnit`, or 1 for a toggle that is on; unset where the value is null or off.
export type ShownSetting = Cascade & {
    readonly token?: `--${string}`;
    readonly tokenUnit?: 'px';
    readonly label: Text;
    readonly control: Control;
    readonly tags: readonly [PageTag, ...SectionTag[]];
    readonly backends?: readonly Backend[];
    readonly mode?: Mode;
    readonly unit?: Text;
    readonly help?: Text;
    readonly links?: readonly Link[];
    readonly view?: undefined;
    readonly state?: undefined;
};

// A setting no page shows. `view: true`: page view state (open panels, page size, filters, sorts), resolved per tab
// session. `state: true`: other state the app keeps (current character, first run).
export type HiddenSetting = Cascade &
    ({ readonly view: true; readonly state?: undefined } | { readonly state: true; readonly view?: undefined }) & {
        readonly label?: undefined;
        readonly control?: undefined;
        readonly tags?: undefined;
    };

export type SettingData = ShownSetting | HiddenSetting;

export type Predicate =
    | boolean
    | { readonly has: string }
    | { readonly key: string; readonly equals: unknown }
    | { readonly key: string; readonly contains: unknown }
    | { readonly and: readonly Predicate[] }
    | { readonly or: readonly Predicate[] }
    | { readonly not: Predicate };

// Element ids and layout the upstream drawers' panels need (public/scripts/drawer-fields.js).
export type DrawerField = {
    readonly element: string;
    readonly block?: string;
    readonly counter?: string;
    readonly inputs?: readonly string[];
    readonly inputName?: string;
    readonly display?: string;
    readonly restore?: string;
    readonly maximize?: true;
    readonly rows?: number;
    readonly group?: string;
    readonly samplers?: readonly string[];
};
export type DrawerGroup = { readonly heading?: Tag; readonly drawer?: true; readonly parent?: string };

export declare const TAGS: Readonly<Record<Tag, Text>>;
export declare const PAGE_TAGS: readonly PageTag[];
export declare const BACKENDS: Readonly<Record<Backend, Text>>;
export declare const SETTINGS: Readonly<Record<string, SettingData>>;
export declare const PLACES: Readonly<Record<string, Predicate>>;
// public/scripts/upstream-paths.js
export declare const PAGE_PATHS: Readonly<Record<string, readonly string[]>>;
export declare const PAGE_DEFAULTS: Readonly<Record<string, unknown>>;
// public/scripts/drawer-fields.js
export declare const DRAWER_FIELDS: Readonly<Record<string, DrawerField>>;
export declare const DRAWER_GROUPS: Readonly<Record<string, DrawerGroup>>;
// Repository paths of the declaration modules and the tables above.
export declare const MODULES: readonly string[];
