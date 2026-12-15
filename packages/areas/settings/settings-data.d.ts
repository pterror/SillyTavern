// The types of settings-data.js, which stays plain JavaScript so the page can load it as served.

export type SettingData = {
    readonly page?: readonly string[];
    readonly sections?: readonly string[];
    readonly file?: string;
    readonly family?: string;
    readonly connection?: string;
    readonly source?: string;
    readonly model?: true;
    readonly regex?: string;
    readonly combine?: 'first' | 'merge' | 'union' | 'all';
    readonly editsAt?: 'user' | 'first';
    readonly sources?: readonly string[];
    readonly textgen?: { readonly only: readonly string[] } | { readonly except: readonly string[] };
    readonly samplers?: readonly string[];
    readonly api?: readonly string[];
    readonly css?: string;
    readonly view?: true;
    readonly default?: unknown;
};

export declare const SETTINGS: Readonly<Record<string, SettingData>>;
