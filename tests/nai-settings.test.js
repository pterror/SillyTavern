import { beforeAll, describe, expect, jest, test, mock } from 'bun:test';

const jqueryElement = {
    append: jest.fn(function () { return this; }),
    children: jest.fn(() => ({ each: jest.fn() })),
    detach: jest.fn(function () { return this; }),
    empty: jest.fn(function () { return this; }),
    find: jest.fn(function () { return this; }),
    on: jest.fn(function () { return this; }),
    prop: jest.fn(function () { return this; }),
    trigger: jest.fn(function () { return this; }),
    val: jest.fn(function () { return this; }),
};

global.$ = jest.fn(() => jqueryElement);

mock.module('../public/script.js', () => ({
    abortStatusCheck: { signal: undefined },
    event_types: {},
    eventSource: { emit: jest.fn() },
    getRequestHeaders: jest.fn(),
    getStoppingStrings: jest.fn(),
    resultCheckStatus: jest.fn(),
    saveSettingsDebounced: jest.fn(),
    setOnlineStatus: jest.fn(),
    startStatusLoading: jest.fn(),
}));
mock.module('../public/scripts/power-user.js', () => ({
    MAX_CONTEXT_DEFAULT: 8192,
    MAX_RESPONSE_DEFAULT: 150,
    power_user: {},
}));
mock.module('../public/scripts/tokenizers.js', () => ({
    getEntryTokenIds: jest.fn(),
    getTokenizerBestMatch: jest.fn(),
    registerEntryTextSource: jest.fn(),
    showDroppedEntries: jest.fn(),
    tokenizers: { NONE: 0 },
}));
mock.module('../public/scripts/utils.js', () => ({
    getSortableDelay: jest.fn(),
    onlyUnique: jest.fn(),
}));
mock.module('../public/scripts/logit-bias.js', () => ({
    buildLogitBiasListResult: jest.fn(),
    createNewLogitBiasEntry: jest.fn(),
    displayLogitBias: jest.fn(),
    getLogitBiasEntryTexts: jest.fn(),
}));
mock.module('../public/scripts/secrets.js', () => ({
    SECRET_KEYS: {},
    secret_state: {},
    writeSecret: jest.fn(),
}));

let loadNovelPreset;
let loadNovelSettings;
let naiSettings;

beforeAll(async () => {
    ({
        loadNovelPreset,
        loadNovelSettings,
        nai_settings: naiSettings,
    } = await import('../public/scripts/nai-settings.js'));
});

describe('NovelAI settings', () => {
    test('preserves a zero Math1 temperature when loading settings', () => {
        loadNovelSettings({ ...naiSettings, math1_temp: 0 });
        expect(naiSettings.math1_temp).toBe(0);

        naiSettings.math1_temp = 1;
        loadNovelPreset({ ...naiSettings, genamt: 150, math1_temp: 0 });
        expect(naiSettings.math1_temp).toBe(0);
    });
});
