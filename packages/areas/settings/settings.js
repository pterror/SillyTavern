import { group, place, setting } from './setting.js';

// The settings area's: the level range of its slider, how its places' settings are grouped, and the places.

export const SETTINGS_PANEL_RANGE = setting('settings_panel/range', { view: true, editsAt: 'first' });
export const RESPONSE_LENGTH = group('response_length', {});
export const CONTEXT_LENGTH = group('context_length', {});
export const UTILITY_PROMPTS = group('utility_prompts', { label: 'Utility Prompts', drawer: true });
export const REQUEST_IMAGES_SETTINGS = group('request_images_settings', {});
export const ADAPTIVE_P_BLOCK = group('adaptive_p_block', {
    label: 'Adaptive-P',
    link: 'https://github.com/MrJackSpade/adaptive-p-docs',
});
export const ADVANCED_SAMPLERS = group('advanced_samplers', { label: 'Advanced Sampler Settings', drawer: true });
export const SMOOTHING_BLOCK = group('smoothingBlock', {
    parent: 'advanced_samplers',
    label: 'Smooth Sampling',
    tip: 'Allows you to use quadratic/cubic transformations to adjust the distribution. Lower Smoothing Factor values will be more creative, usually between 0.2-0.3 is the sweetspot (assuming the curve = 1). Higher Smoothing Curve values will make the curve steeper, which will punish low probability choices more aggressively. 1.0 curve is equivalent to only using Smoothing Factor.',
    tipI18n: 'Smooth_Sampling_desc',
});
export const XTC_BLOCK = group('xtc_block', {
    parent: 'advanced_samplers',
    label: 'Exclude Top Choices (XTC)',
    link: 'https://github.com/oobabooga/text-generation-webui/pull/6335',
});
export const DRY_BLOCK = group('dryBlock', {
    parent: 'advanced_samplers',
    label: 'DRY Repetition Penalty',
    tip: 'DRY penalizes tokens that would extend the end of the input into a sequence that has previously occurred in the input. Set multiplier to 0 to disable.',
    tipI18n: 'DRY_Repetition_Penalty_desc',
    link: 'https://github.com/oobabooga/text-generation-webui/pull/5677',
});
export const DYNATEMP_BLOCK_OOBA = group('dynatemp_block_ooba', {
    parent: 'advanced_samplers',
    label: 'Dynamic Temperature',
});
export const MIROSTAT_BLOCK_OOBA = group('mirostat_block_ooba', {
    parent: 'advanced_samplers',
    label: 'Mirostat',
    tip: 'Mirostat is a thermostat for output perplexity.\rMirostat matches the output perplexity to that of the input, thus avoiding the repetition trap\r(where, as the autoregressive inference produces text, the perplexity of the output tends toward zero)\rand the confusion trap (where the perplexity diverges).\rFor details, see the paper Mirostat: A Neural Text Decoding Algorithm that Directly Controls Perplexity by Basu et al. (2020).\rMode chooses the Mirostat version. 0=disable, 1=Mirostat 1.0 (llama.cpp only), 2=Mirostat 2.0.\rTau = Variability parameter for Mirostat outputs.\rEta = Learning rate of Mirostat.',
    tipI18n: 'Mirostat_desc',
});
export const GRAMMAR_BLOCK_OOBA = group('grammar_block_ooba', {
    parent: 'advanced_samplers',
    label: 'Grammar String',
    tip: "GBNF or EBNF, depends on the backend in use. If you're using this you should know which.",
    link: 'https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md',
});
export const JSON_SCHEMA_BLOCK = group('json_schema_block', {
    parent: 'advanced_samplers',
    label: 'JSON Schema',
    link: 'https://json-schema.org/learn/getting-started-step-by-step',
});
export const BEAM_SEARCH_BLOCK = group('beamSearchBlock', {
    label: 'Beam Search',
    i18n: 'Beam search',
    tip: 'A greedy, brute-force algorithm used in LLM sampling to find the most likely sequence of words or tokens. It expands multiple candidate sequences at once, maintaining a fixed number (beam width) of top sequences at each step.',
});
export const CONTRASTIVE_SEARCH_BLOCK = group('contrastiveSearchBlock', {
    label: 'Contrastive Search',
    i18n: 'Contrastive search',
    tip: 'A sampler that encourages diversity while maintaining coherence, by exploiting the isotropicity of the representation space of most LLMs. For details, see the paper A Contrastive Framework for Neural Text Generation by Su et al. (2022).',
    tipI18n: 'Contrastive_search_txt',
});
export const TEXTGEN_FLAGS = group('textgen_flags', {});
export const BANNED_TOKENS_BLOCK_OOBA = group('banned_tokens_block_ooba', {
    label: 'Banned Tokens/Strings',
    i18n: 'Banned Tokens',
    tip: "Enter sequences you don't want to appear in the output.\rUnquoted text will be tokenized in the back end and banned as tokens.\r[token ids] will be banned as-is.\rMost tokens have a leading space. Use token counter (with the correct tokenizer selected first!) if you are unsure.\rEnclose text in double quotes to ban the entire string as a set.\rQuoted Strings and [Token ids] must be on their own line.",
    tipI18n: 'LLaMA / Mistral / Yi models only',
});
export const BANNED_TOKENS_CONTROLS_OOBA = group('banned_tokens_controls_ooba', { parent: 'banned_tokens_block_ooba' });
export const CFG_BLOCK_OOBA = group('cfg_block_ooba', {
    label: 'CFG',
    tip: 'Classifier-free guidance.',
    tipI18n: 'Classifier Free Guidance. More helpful tip coming soon',
});
export const WI_SCAN = group('wi_scan', {});
export const WI_BUDGET = group('wi_budget', {});
export const WI_RECURSION = group('wi_recursion', {});

const category = (/** @type {string} */ name) => ({ key: 'category', equals: name });
const family = (/** @type {string} */ name) => ({ key: 'family', equals: name });

// The places of the interface: the settings panels, the AI response drawer they are in, and the Backgrounds and
// Personas pages. Its slider lists the levels whose statements touch a place's settings.
export const PANELS = [
    place('commonLengths', { and: [{ or: [category('length'), category('streaming')] }, { not: family('cc') }] }),
    place('ccContext', { and: [family('cc'), { or: [category('length'), category('replies')] }] }),
    place('ccSamplers', { and: [family('cc'), { or: [category('streaming'), category('sampling')] }] }),
    place('ccUtility', { and: [family('cc'), { or: [category('prompt'), category('seed')] }] }),
    place('ccOptions', { and: [family('cc'), { or: [category('request'), category('prefill')] }] }),
    place('tgTop', { and: [family('textgen'), category('replies')] }),
    place('tgSamplers', {
        and: [
            family('textgen'),
            { or: [category('sampling'), category('seed'), category('request'), category('constraint')] },
        ],
    }),
    place('tgCfg', { and: [family('textgen'), category('guidance')] }),
];
export const AI_RESPONSE = place('aiResponse', { or: PANELS.map((panel) => panel.predicate) });
export const WORLD_INFO = place('worldInfo', { and: [family('worldInfo'), category('activation')] });
export const BACKGROUNDS = place('backgrounds', { key: 'subject', equals: 'background' });
export const PERSONAS = place('personas', { key: 'subject', equals: 'persona' });
