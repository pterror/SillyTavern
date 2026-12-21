// Upstream value forms -> app forms (public/scripts/upstream-values.js), for convert-setting-values.mjs and
// convert-settings-statements.mjs.
import { CONVERTED_SETTINGS, valueFromUpstream, valueToUpstream } from '../public/scripts/upstream-values.js';
import { CONNECTION_TYPE, TOKENIZER } from '../public/scripts/settings.js';
import { singleOf } from '../src/settings-cascade.js';

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

/** The app's old numeric tokenizer ids (>= 1000) -> names. Upstream ids are handled in upstream-values.js. */
const FORMER_TOKENIZER_IDS = new Map(Object.entries({
    1000: 'qwen3', 1001: 'llama3_1', 1002: 'nemo_tekken', 1003: 'kimi', 1004: 'qwen2_vl', 1005: 'qwen2_5',
    1006: 'qwen3_5', 1007: 'qwen3_5_base', 1008: 'qwen3_8', 1009: 'codeqwen1_5', 1010: 'deepseek_v2',
    1011: 'deepseek_v2_5', 1012: 'deepseek_r1', 1013: 'deepseek_v3_1', 1014: 'deepseek_v3_2', 1015: 'deepseek_v4',
    1016: 'deepseek_v4_1', 1017: 'deepseek_r1_distill_qwen', 1018: 'deepseek_r1_distill_llama',
    1019: 'deepseek_r1_0528_qwen3', 1020: 'gemma_4', 1021: 'gemma_4_assistant', 1022: 'gemma_3_it',
    1023: 'gemma_3_pt', 1024: 'gemma_3n', 1025: 'codegemma', 1026: 'gemma_2_jpn', 1027: 'llama3_1_base',
    1028: 'llama3_3', 1029: 'llama4', 1030: 'llama_guard_3_8b', 1031: 'llama_guard_3_11b_vision',
    1032: 'llama_guard_2', 1033: 'llama_guard_4', 1034: 'mistral_7b_v0_3', 1035: 'mathstral',
    1036: 'mistral_large_2411', 1037: 'mistral_7b_v0_3_hf', 1038: 'codestral_22b_hf', 1039: 'codestral_mamba_hf',
    1040: 'mathstral_hf', 1041: 'mistral_large_2411_hf', 1042: 'ministral_8b_2410_hf',
    1043: 'ministral_3_instruct_hf', 1044: 'ministral_3_base_hf', 1045: 'mistral_small_4_hf',
    1046: 'shieldstral_hf', 1047: 'mistral_small_3_hf', 1048: 'command_a_vision', 1049: 'command_a_plus',
    1050: 'aya_vision_32b', 1051: 'tiny_aya', 1052: 'tiny_aya_base', 1053: 'command_r_08_2024_hf',
    1054: 'aya_vision_32b_hf', 1055: 'glm_4_0414', 1056: 'glm_4_5', 1057: 'glm_5', 1058: 'glm_edge',
    1059: 'autoglm_phone', 1060: 'kimi_k2_base', 1061: 'kimi_k2_thinking', 1062: 'kimi_k2_5', 1063: 'kimi_k3',
    1064: 'kimi_vl', 1065: 'moonlight', 1066: 'minimax_text_01', 1067: 'minimax_m1', 1068: 'minimax_m2',
    1069: 'minimax_m3', 1070: 'gpt_oss', 1071: 'phi_1', 1072: 'phi_3_hf', 1073: 'phi_3_small', 1074: 'phi_3_vision',
    1075: 'phi_4', 1076: 'phi_4_mini', 1077: 'phi_4_multimodal', 1078: 'phi_4_reasoning',
    1079: 'phi_4_reasoning_vision', 1080: 'nemotron_4', 1081: 'llama_3_1_nemotron_51b', 1082: 'nemotron_h',
    1083: 'llama_3_1_nemotron_nano_vl', 1084: 'acereason_nemotron_1_1', 1085: 'nemotron_nano_12b_v2_vl',
    1086: 'nemotron_3',
}).map(([id, name]) => [Number(id), name]));

const RENAMED_TYPES = Object.freeze({ makersuite: 'google_ai_studio', ooba: 'text_generation_webui' });

/** Settings that became others, by old name; the value carries over. Several may become one: the first stated wins. */
const RENAMED_SETTINGS = Object.freeze({
    'background/tile_size': 'theme/thumbnail_size',
    'persona/tile_size': 'theme/thumbnail_size',
});

/** Settings whose values may be in an old form. */
const NAMES = new Set([...CONVERTED_SETTINGS, CONNECTION_TYPE.name]);

/**
 * Idempotent.
 * @param {string} name
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueNow(name, value) {
    if (name === TOKENIZER.name && (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))) {
        const former = FORMER_TOKENIZER_IDS.get(Number(value));
        if (former !== undefined) return former;
    }
    if (name === CONNECTION_TYPE.name && typeof value === 'string' && Object.hasOwn(RENAMED_TYPES, value)) return RENAMED_TYPES[/** @type {keyof typeof RENAMED_TYPES} */ (value)];
    return valueFromUpstream(name, value);
}

/**
 * Converts unconditional values with `valueNow`, and states a renamed setting's value as the new setting's unless the
 * list states that already, or an earlier renamed one became it (the old statement then goes). Returns `list` itself when unchanged.
 * @param {unknown} list
 * @param {(name: string) => void} tell called with each changed setting name; never the value, which may be prompt
 *   text or a URL
 * @returns {unknown}
 */
export function withValuesNow(list, tell) {
    if (!Array.isArray(list)) return list;
    let more = false;
    const stated = new Set(list.map(singleOf));
    const out = list.flatMap((/** @type {Statement} */ statement) => {
        const name = singleOf(statement);
        if (name !== undefined && Object.hasOwn(RENAMED_SETTINGS, name)) {
            more = true;
            tell(name);
            const now = RENAMED_SETTINGS[/** @type {keyof typeof RENAMED_SETTINGS} */ (name)];
            if (stated.has(now)) return [];
            stated.add(now);
            return [{ ...statement, set: { ...statement.set, equals: now } }];
        }
        if (name === undefined || !NAMES.has(name)) return statement;
        const value = valueNow(name, statement.value);
        if (JSON.stringify(value) === JSON.stringify(statement.value)) return statement;
        more = true;
        tell(name);
        return { ...statement, value };
    });
    return more ? out : list;
}

/**
 * Inverse of `valueNow`.
 * @param {string} name
 * @param {unknown} value
 */
export const valueBefore = (name, value) => (NAMES.has(name) ? valueToUpstream(name, value) : value);
