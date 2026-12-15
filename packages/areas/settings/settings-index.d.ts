// The types of settings-index.js, which scripts/settings-index.mjs writes as plain JavaScript so the page can load it
// as served.

export type FieldKind = 'range' | 'number' | 'checkbox' | 'select' | 'text' | 'choice' | 'json';

export type FieldOption = {
    readonly value: string | number;
    readonly label: string;
    readonly i18n?: string;
    readonly description?: string;
    readonly descriptionI18n?: string;
};

// A text shown under a field for the chat completion `sources` listed (all when none are), or for all but those.
export type FieldHint = {
    readonly text: string;
    readonly i18n?: string;
    readonly sources?: readonly string[];
    readonly except?: true;
};

export type SettingData = {
    readonly page?: readonly string[];
    readonly sections?: readonly string[];
    readonly file?: string;
    readonly family?: string;
    readonly connection?: 'type' | 'mode' | 'url' | 'model' | 'secret' | 'option';
    readonly pageDefaults?: Readonly<Record<string, unknown>>;
    readonly regex?: string;
    readonly combine?: 'first' | 'merge' | 'union' | 'all';
    readonly editsAt?: 'user' | 'first';
    readonly sources?: readonly string[];
    readonly textgen?: { readonly only: readonly string[] } | { readonly except: readonly string[] };
    readonly samplers?: readonly string[];
    readonly api?: readonly string[];
    readonly css?: string;
    readonly view?: true;
    readonly copied?: false;
    readonly default?: unknown;
    readonly category?: string;
    readonly subject?: string;
    readonly label?: string;
    readonly i18n?: string;
    readonly kind?: FieldKind;
    readonly element?: string;
    readonly block?: string;
    readonly counter?: string;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly whole?: true;
    readonly limits?: 'context' | 'response';
    readonly options?: readonly FieldOption[];
    readonly inputs?: readonly string[];
    readonly excludes?: string;
    readonly tip?: string;
    readonly tipI18n?: string;
    readonly description?: string;
    readonly descriptionI18n?: string;
    readonly hints?: readonly FieldHint[];
    readonly link?: string;
    readonly placeholder?: string;
    readonly placeholderI18n?: string;
    readonly rows?: number;
    readonly inputName?: string;
    readonly monospace?: true;
    readonly maximize?: true;
    readonly restore?: string;
    readonly display?: string;
    readonly group?: string;
};

export type GroupData = {
    readonly label?: string;
    readonly i18n?: string;
    readonly tip?: string;
    readonly tipI18n?: string;
    readonly link?: string;
    readonly drawer?: true;
    readonly parent?: string;
};

export type Predicate =
    | boolean
    | { readonly has: string }
    | { readonly key: string; readonly equals: unknown }
    | { readonly key: string; readonly contains: unknown }
    | { readonly and: readonly Predicate[] }
    | { readonly or: readonly Predicate[] }
    | { readonly not: Predicate };

export declare const SETTINGS: Readonly<Record<string, SettingData>>;
export declare const GROUPS: Readonly<Record<string, GroupData>>;
export declare const PLACES: Readonly<Record<string, Predicate>>;
// The declaration modules' paths in the repository.
export declare const MODULES: readonly string[];
