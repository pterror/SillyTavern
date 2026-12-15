import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import { SETTINGS } from './settings-data.js';

export type FieldKind = 'range' | 'number' | 'checkbox' | 'select' | 'text' | 'choice' | 'json';

export type Field = {
    id: string;
    // The setting's name, and the page's path of it (its `page` in settings-data.js).
    setting: string;
    path: string;
    kind: FieldKind;
    label: string;
    tip?: string;
    min?: number;
    max?: number;
    step?: number;
    options?: { value: string | number; label: string }[];
    inputs?: string[];
    family: 'cc' | 'textgen' | 'common' | 'worldInfo';
    whole?: true;
    // The path of a number field this one turns off: set to anything but 0, this sets that one to 0 in the same write.
    excludes?: string;
    group?: { id: string | null; label: string };
    // What the setting's metadata says of it (settings-data.js).
    sources?: readonly string[];
    textgen?: { readonly only: readonly string[] } | { readonly except: readonly string[] };
    samplers?: readonly string[];
    api?: readonly string[];
    limits?: 'context' | 'response';
};

export type SamplerSelect = { manual: boolean; visible: readonly string[] };

export const SERVER_FAMILIES: readonly Field['family'][] = ['cc', 'textgen', 'common', 'worldInfo'];

export const LIMITS = {
    context: { locked: { min: 512, max: 8192, step: 64 }, unlocked: { min: 512, max: 512 * 1024, step: 512 } },
    response: { locked: { min: 16, max: 2048, step: 1 }, unlocked: { min: 16, max: 64 * 1024, step: 1 } },
} as const;

export type Range = { min: number | undefined; max: number | undefined; step: number | undefined };

export function rangeOf(field: Field, unlocked: boolean): Range {
    if (field.limits === undefined) return { min: field.min, max: field.max, step: field.step };
    const limit = LIMITS[field.limits][unlocked ? 'unlocked' : 'locked'];
    if (field.limits === 'context' && field.id !== 'max_context')
        return { min: field.min, max: limit.max, step: field.step };
    return { ...limit };
}

/** A field as listed: its setting's metadata gives the rest. */
type FieldEntry = Omit<Field, 'path' | 'sources' | 'textgen' | 'samplers' | 'api'>;

function fieldOf(entry: FieldEntry): Field {
    const data = SETTINGS[entry.setting];
    const path = data?.page?.[0];
    if (data === undefined || path === undefined) throw new Error(`${entry.setting} is no setting the page holds`);
    return {
        ...entry,
        path,
        ...(data.sources === undefined ? {} : { sources: data.sources }),
        ...(data.textgen === undefined ? {} : { textgen: data.textgen }),
        ...(data.samplers === undefined ? {} : { samplers: data.samplers }),
        ...(data.api === undefined ? {} : { api: data.api }),
    };
}

const FIELD_ENTRIES: readonly FieldEntry[] = [
    {
        id: 'oai_max_context_unlocked',
        setting: 'preset.openai/max_context_unlocked',
        kind: 'checkbox',
        label: 'Unlocked Context Size',
        family: 'cc',
    },
    {
        id: 'openai_max_context',
        setting: 'preset.openai/openai_max_context',
        kind: 'range',
        label: 'Context Size (tokens)',
        min: 512,
        max: 4095,
        step: 1,
        family: 'cc',
    },
    {
        id: 'openai_max_tokens',
        setting: 'preset.openai/openai_max_tokens',
        kind: 'number',
        label: 'Max Response Length (tokens)',
        min: 1,
        max: 128000,
        step: 1,
        family: 'cc',
    },
    {
        id: 'n_openai',
        setting: 'preset.openai/n',
        kind: 'number',
        label: 'Swipes per generation',
        min: 1,
        family: 'cc',
    },
    { id: 'stream_toggle', setting: 'preset.openai/stream_openai', kind: 'checkbox', label: 'Streaming', family: 'cc' },
    {
        id: 'temp_openai',
        setting: 'preset.openai/temperature',
        kind: 'range',
        label: 'Temperature',
        min: 0,
        max: 2,
        step: 0.01,
        family: 'cc',
    },
    {
        id: 'freq_pen_openai',
        setting: 'preset.openai/frequency_penalty',
        kind: 'range',
        label: 'Frequency Penalty',
        min: -2,
        max: 2,
        step: 0.01,
        family: 'cc',
    },
    {
        id: 'pres_pen_openai',
        setting: 'preset.openai/presence_penalty',
        kind: 'range',
        label: 'Presence Penalty',
        min: -2,
        max: 2,
        step: 0.01,
        family: 'cc',
    },
    {
        id: 'top_k_openai',
        setting: 'preset.openai/top_k',
        kind: 'range',
        label: 'Top K',
        min: 0,
        max: 500,
        step: 1,
        family: 'cc',
    },
    {
        id: 'top_p_openai',
        setting: 'preset.openai/top_p',
        kind: 'range',
        label: 'Top P',
        min: 0,
        max: 1,
        step: 0.01,
        family: 'cc',
    },
    {
        id: 'repetition_penalty_openai',
        setting: 'preset.openai/repetition_penalty',
        kind: 'range',
        label: 'Repetition Penalty',
        min: 1,
        max: 2,
        step: 0.01,
        family: 'cc',
    },
    {
        id: 'min_p_openai',
        setting: 'preset.openai/min_p',
        kind: 'range',
        label: 'Min P',
        min: 0,
        max: 1,
        step: 0.001,
        family: 'cc',
    },
    {
        id: 'top_a_openai',
        setting: 'preset.openai/top_a',
        kind: 'range',
        label: 'Top A',
        min: 0,
        max: 1,
        step: 0.001,
        family: 'cc',
    },
    {
        id: 'impersonation_prompt_textarea',
        setting: 'preset.openai/impersonation_prompt',
        kind: 'text',
        label: 'Impersonation prompt',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'wi_format_textarea',
        setting: 'preset.openai/wi_format',
        kind: 'text',
        label: 'World Info format template',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'group_nudge_prompt_textarea',
        setting: 'preset.openai/group_nudge_prompt',
        kind: 'text',
        label: 'Group Nudge prompt template',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'newchat_prompt_textarea',
        setting: 'preset.openai/new_chat_prompt',
        kind: 'text',
        label: 'New Chat',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'newgroupchat_prompt_textarea',
        setting: 'preset.openai/new_group_chat_prompt',
        kind: 'text',
        label: 'New Group Chat',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'newexamplechat_prompt_textarea',
        setting: 'preset.openai/new_example_chat_prompt',
        kind: 'text',
        label: 'New Example Chat',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'continue_nudge_prompt_textarea',
        setting: 'preset.openai/continue_nudge_prompt',
        kind: 'text',
        label: 'Continue nudge',
        tip: 'Restore default',
        family: 'cc',
    },
    {
        id: 'send_if_empty_textarea',
        setting: 'preset.openai/send_if_empty',
        kind: 'text',
        label: 'Replace empty message',
        family: 'cc',
    },
    {
        id: 'seed_openai',
        setting: 'preset.openai/seed',
        kind: 'number',
        label: 'Seed',
        min: -1,
        max: 2147483647,
        family: 'cc',
    },
    {
        id: 'names_behavior',
        setting: 'preset.openai/names_behavior',
        kind: 'choice',
        label: 'Character Names Behavior',
        options: [
            { value: -1, label: 'None' },
            { value: 0, label: 'Default' },
            { value: 1, label: 'Completion Object' },
            { value: 2, label: 'Message Content' },
        ],
        inputs: [
            'character_names_none',
            'character_names_default',
            'character_names_completion',
            'character_names_content',
        ],
        family: 'cc',
    },
    {
        id: 'continue_postfix',
        setting: 'preset.openai/continue_postfix',
        kind: 'choice',
        label: 'Continue Postfix',
        options: [
            { value: '', label: 'None' },
            { value: ' ', label: 'Space' },
            { value: '\n', label: 'Newline' },
            { value: '\n\n', label: 'Double Newline' },
        ],
        inputs: [
            'continue_postfix_none',
            'continue_postfix_space',
            'continue_postfix_newline',
            'continue_postfix_double_newline',
        ],
        family: 'cc',
    },
    {
        id: 'continue_prefill',
        setting: 'preset.openai/continue_prefill',
        kind: 'checkbox',
        label: 'Continue prefill',
        family: 'cc',
    },
    {
        id: 'squash_system_messages',
        setting: 'preset.openai/squash_system_messages',
        kind: 'checkbox',
        label: 'Squash system messages',
        family: 'cc',
    },
    {
        id: 'use_sysprompt',
        setting: 'preset.openai/use_sysprompt',
        kind: 'checkbox',
        label: 'Use system prompt',
        family: 'cc',
    },
    {
        id: 'openai_enable_web_search',
        setting: 'preset.openai/enable_web_search',
        kind: 'checkbox',
        label: 'Enable web search',
        family: 'cc',
    },
    {
        id: 'openai_function_calling',
        setting: 'preset.openai/function_calling',
        kind: 'checkbox',
        label: 'Enable function calling',
        tip: 'Supported by the current model',
        family: 'cc',
    },
    {
        id: 'tool_call_recurse_limit',
        setting: 'preset.openai/tool_call_recurse_limit',
        kind: 'range',
        label: 'Tool Call Recursion Limit',
        tip: 'Maximum number of tool call recursion steps per generation.',
        min: 1,
        max: 50,
        step: 1,
        family: 'cc',
    },
    {
        id: 'tool_reasoning_mode',
        setting: 'preset.openai/tool_reasoning_mode',
        kind: 'select',
        label: 'Interleaved Thinking',
        options: [
            { value: 'disabled', label: 'Disabled' },
            { value: 'since_last_user', label: 'Since Last User Message' },
            { value: 'active_chain', label: 'Active Tool Chain' },
        ],
        family: 'cc',
    },
    {
        id: 'openai_media_inlining',
        setting: 'preset.openai/media_inlining',
        kind: 'checkbox',
        label: 'Send inline media',
        tip: 'Supported by the current model',
        family: 'cc',
    },
    {
        id: 'openai_inline_image_quality',
        setting: 'preset.openai/inline_image_quality',
        kind: 'select',
        label: 'Inline Image Quality',
        options: [
            { value: 'auto', label: 'Auto' },
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' },
        ],
        family: 'cc',
    },
    {
        id: 'openai_request_images',
        setting: 'preset.openai/request_images',
        kind: 'checkbox',
        label: 'Request inline images',
        family: 'cc',
    },
    {
        id: 'request_image_resolution',
        setting: 'preset.openai/request_image_resolution',
        kind: 'select',
        label: 'Resolution',
        options: [
            { value: '', label: 'Auto' },
            { value: '1K', label: '1K' },
            { value: '2K', label: '2K' },
            { value: '4K', label: '4K' },
        ],
        family: 'cc',
    },
    {
        id: 'request_image_aspect_ratio',
        setting: 'preset.openai/request_image_aspect_ratio',
        kind: 'select',
        label: 'Aspect Ratio',
        options: [
            { value: '', label: 'Auto' },
            { value: '1:1', label: '1:1' },
            { value: '9:16', label: '9:16' },
            { value: '16:9', label: '16:9' },
            { value: '3:4', label: '3:4' },
            { value: '4:3', label: '4:3' },
            { value: '3:2', label: '3:2' },
            { value: '2:3', label: '2:3' },
            { value: '5:4', label: '5:4' },
            { value: '4:5', label: '4:5' },
            { value: '21:9', label: '21:9' },
        ],
        family: 'cc',
    },
    {
        id: 'openai_show_thoughts',
        setting: 'preset.openai/show_thoughts',
        kind: 'checkbox',
        label: 'Request model reasoning',
        family: 'cc',
    },
    {
        id: 'openai_reasoning_effort',
        setting: 'preset.openai/reasoning_effort',
        kind: 'select',
        label: 'Reasoning Effort',
        options: [
            { value: 'auto', label: 'Auto' },
            { value: 'min', label: 'Minimum' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Maximum' },
        ],
        family: 'cc',
    },
    {
        id: 'openai_verbosity',
        setting: 'preset.openai/verbosity',
        kind: 'select',
        label: 'Verbosity',
        options: [
            { value: 'auto', label: 'Auto' },
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
        ],
        family: 'cc',
    },
    {
        id: 'claude_assistant_prefill',
        setting: 'preset.openai/assistant_prefill',
        kind: 'text',
        label: 'Assistant Prefill',
        tip: 'Expand the editor',
        family: 'cc',
    },
    {
        id: 'claude_assistant_impersonation',
        setting: 'preset.openai/assistant_impersonation',
        kind: 'text',
        label: 'Assistant Impersonation Prefill',
        tip: 'Expand the editor',
        family: 'cc',
    },
    {
        id: 'n_textgenerationwebui',
        setting: 'text/n',
        kind: 'number',
        label: 'Swipes per generation',
        min: 1,
        step: 1,
        family: 'textgen',
    },
    {
        id: 'temp_textgenerationwebui',
        setting: 'preset.textgenerationwebui/temp',
        kind: 'range',
        label: 'Temperature',
        tip: 'Temperature controls the randomness in token selection',
        min: 0,
        max: 5,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'top_k_textgenerationwebui',
        setting: 'preset.textgenerationwebui/top_k',
        kind: 'range',
        label: 'Top K',
        tip: 'Top_K_desc',
        min: -1,
        max: 500,
        step: 1,
        family: 'textgen',
    },
    {
        id: 'top_p_textgenerationwebui',
        setting: 'preset.textgenerationwebui/top_p',
        kind: 'range',
        label: 'Top P',
        tip: 'Top_P_desc',
        min: 0,
        max: 1,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'typical_p_textgenerationwebui',
        setting: 'preset.textgenerationwebui/typical_p',
        kind: 'range',
        label: 'Typical P',
        tip: 'Typical_P_desc',
        min: 0,
        max: 1,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'min_p_textgenerationwebui',
        setting: 'preset.textgenerationwebui/min_p',
        kind: 'range',
        label: 'Min P',
        tip: 'Min_P_desc',
        min: 0,
        max: 1,
        step: 0.001,
        family: 'textgen',
    },
    {
        id: 'top_a_textgenerationwebui',
        setting: 'preset.textgenerationwebui/top_a',
        kind: 'range',
        label: 'Top A',
        tip: 'Top_A_desc',
        min: 0,
        max: 1,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'tfs_textgenerationwebui',
        setting: 'preset.textgenerationwebui/tfs',
        kind: 'range',
        label: 'TFS',
        tip: 'Tail_Free_Sampling_desc',
        min: 0,
        max: 1,
        step: 0.001,
        family: 'textgen',
    },
    {
        id: 'epsilon_cutoff_textgenerationwebui',
        setting: 'preset.textgenerationwebui/epsilon_cutoff',
        kind: 'range',
        label: 'Epsilon Cutoff',
        tip: 'Epsilon cutoff sets a probability floor below which tokens are excluded from being sampled',
        min: 0,
        max: 9,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'nsigma_textgenerationwebui',
        setting: 'preset.textgenerationwebui/nsigma',
        kind: 'range',
        label: 'Top nsigma',
        min: 0,
        max: 5,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'min_keep_textgenerationwebui',
        setting: 'preset.textgenerationwebui/min_keep',
        kind: 'range',
        label: 'Min Keep',
        min: 0,
        max: 50,
        step: 1,
        family: 'textgen',
    },
    {
        id: 'eta_cutoff_textgenerationwebui',
        setting: 'preset.textgenerationwebui/eta_cutoff',
        kind: 'range',
        label: 'Eta Cutoff',
        tip: 'Eta_Cutoff_desc',
        min: 0,
        max: 20,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'rep_pen_textgenerationwebui',
        setting: 'preset.textgenerationwebui/rep_pen',
        kind: 'range',
        label: 'Repetition Penalty',
        min: 1,
        max: 3,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'rep_pen_range_textgenerationwebui',
        setting: 'preset.textgenerationwebui/rep_pen_range',
        kind: 'range',
        label: 'Repetition Penalty Range',
        min: -1,
        max: 8192,
        step: 1,
        family: 'textgen',
        limits: 'context',
    },
    {
        id: 'rep_pen_slope_textgenerationwebui',
        setting: 'preset.textgenerationwebui/rep_pen_slope',
        kind: 'range',
        label: 'Repetition Penalty Slope',
        min: 0,
        max: 10,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'rep_pen_decay_textgenerationwebui',
        setting: 'preset.textgenerationwebui/rep_pen_decay',
        kind: 'range',
        label: 'Repetition Penalty Decay',
        min: -1,
        max: 8192,
        step: 1,
        family: 'textgen',
        limits: 'context',
    },
    {
        id: 'encoder_rep_pen_textgenerationwebui',
        setting: 'preset.textgenerationwebui/encoder_rep_pen',
        kind: 'range',
        label: 'Encoder Repetition Penalty',
        min: 0.8,
        max: 1.5,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'freq_pen_textgenerationwebui',
        setting: 'preset.textgenerationwebui/freq_pen',
        kind: 'range',
        label: 'Frequency Penalty',
        min: -2,
        max: 2,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'presence_pen_textgenerationwebui',
        setting: 'preset.textgenerationwebui/presence_pen',
        kind: 'range',
        label: 'Presence Penalty',
        min: -2,
        max: 2,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'no_repeat_ngram_size_textgenerationwebui',
        setting: 'preset.textgenerationwebui/no_repeat_ngram_size',
        kind: 'range',
        label: 'No Repeat Ngram Size',
        min: 0,
        max: 20,
        step: 1,
        family: 'textgen',
    },
    {
        id: 'skew_textgenerationwebui',
        setting: 'preset.textgenerationwebui/skew',
        kind: 'range',
        label: 'Skew',
        min: -5,
        max: 5,
        step: 0.01,
        family: 'textgen',
    },
    {
        id: 'min_length_textgenerationwebui',
        setting: 'preset.textgenerationwebui/min_length',
        kind: 'range',
        label: 'Min Length',
        min: 0,
        max: 2000,
        step: 1,
        family: 'textgen',
    },
    {
        id: 'max_tokens_second_textgenerationwebui',
        setting: 'text/max_tokens_second',
        kind: 'range',
        label: 'Max Tokens per Second',
        min: 0,
        max: 20,
        step: 1,
        family: 'textgen',
    },
    {
        id: 'adaptive_target_textgenerationwebui',
        setting: 'preset.textgenerationwebui/adaptive_target',
        kind: 'range',
        label: 'Target',
        min: -0.01,
        max: 1,
        step: 0.01,
        family: 'textgen',
        group: { id: 'adaptive_p_block', label: 'Adaptive-P' },
    },
    {
        id: 'adaptive_decay_textgenerationwebui',
        setting: 'preset.textgenerationwebui/adaptive_decay',
        kind: 'range',
        label: 'Decay',
        min: 0,
        max: 0.99,
        step: 0.01,
        family: 'textgen',
        group: { id: 'adaptive_p_block', label: 'Adaptive-P' },
    },
    {
        id: 'smoothing_factor_textgenerationwebui',
        setting: 'preset.textgenerationwebui/smoothing_factor',
        kind: 'range',
        label: 'Smoothing Factor',
        min: 0,
        max: 10,
        step: 0.01,
        family: 'textgen',
        group: { id: 'smoothingBlock', label: 'Smooth Sampling' },
    },
    {
        id: 'smoothing_curve_textgenerationwebui',
        setting: 'preset.textgenerationwebui/smoothing_curve',
        kind: 'range',
        label: 'Smoothing Curve',
        min: 1,
        max: 10,
        step: 0.01,
        family: 'textgen',
        group: { id: 'smoothingBlock', label: 'Smooth Sampling' },
    },
    {
        id: 'xtc_threshold_textgenerationwebui',
        setting: 'preset.textgenerationwebui/xtc_threshold',
        kind: 'range',
        label: 'Threshold',
        min: 0,
        max: 0.5,
        step: 0.01,
        family: 'textgen',
        group: { id: 'xtc_block', label: 'Exclude Top Choices (XTC)' },
    },
    {
        id: 'xtc_probability_textgenerationwebui',
        setting: 'preset.textgenerationwebui/xtc_probability',
        kind: 'range',
        label: 'Probability',
        min: 0,
        max: 1,
        step: 0.01,
        family: 'textgen',
        group: { id: 'xtc_block', label: 'Exclude Top Choices (XTC)' },
    },
    {
        id: 'dry_multiplier_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dry_multiplier',
        kind: 'range',
        label: 'Multiplier',
        min: 0,
        max: 5,
        step: 0.01,
        family: 'textgen',
        group: { id: 'dryBlock', label: 'DRY Repetition Penalty' },
    },
    {
        id: 'dry_base_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dry_base',
        kind: 'range',
        label: 'Base',
        min: 1,
        max: 4,
        step: 0.01,
        family: 'textgen',
        group: { id: 'dryBlock', label: 'DRY Repetition Penalty' },
    },
    {
        id: 'dry_allowed_length_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dry_allowed_length',
        kind: 'range',
        label: 'Allowed Length',
        min: 1,
        max: 20,
        step: 1,
        family: 'textgen',
        group: { id: 'dryBlock', label: 'DRY Repetition Penalty' },
    },
    {
        id: 'dry_penalty_last_n_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dry_penalty_last_n',
        kind: 'range',
        label: 'Penalty Range',
        min: 0,
        max: 8192,
        step: 1,
        family: 'textgen',
        group: { id: 'dryBlock', label: 'DRY Repetition Penalty' },
        limits: 'context',
    },
    {
        id: 'dry_sequence_breakers_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dry_sequence_breakers',
        kind: 'text',
        label: 'Sequence Breakers',
        family: 'textgen',
        group: { id: 'dryBlock', label: 'DRY Repetition Penalty' },
    },
    {
        id: 'dynatemp_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dynatemp',
        kind: 'checkbox',
        label: 'Dynamic Temperature',
        family: 'textgen',
        group: { id: 'dynatemp_block_ooba', label: 'Dynamic Temperature' },
    },
    {
        id: 'min_temp_textgenerationwebui',
        setting: 'preset.textgenerationwebui/min_temp',
        kind: 'range',
        label: 'Minimum Temp',
        min: 0,
        max: 5,
        step: 0.01,
        family: 'textgen',
        group: { id: 'dynatemp_block_ooba', label: 'Dynamic Temperature' },
    },
    {
        id: 'max_temp_textgenerationwebui',
        setting: 'preset.textgenerationwebui/max_temp',
        kind: 'range',
        label: 'Maximum Temp',
        min: 0,
        max: 5,
        step: 0.01,
        family: 'textgen',
        group: { id: 'dynatemp_block_ooba', label: 'Dynamic Temperature' },
    },
    {
        id: 'dynatemp_exponent_textgenerationwebui',
        setting: 'preset.textgenerationwebui/dynatemp_exponent',
        kind: 'range',
        label: 'Exponent',
        min: 0.001,
        max: 10,
        step: 0.001,
        family: 'textgen',
        group: { id: 'dynatemp_block_ooba', label: 'Dynamic Temperature' },
    },
    {
        id: 'mirostat_mode_textgenerationwebui',
        setting: 'preset.textgenerationwebui/mirostat_mode',
        kind: 'range',
        label: 'Mirostat Mode',
        min: 0,
        max: 2,
        step: 1,
        family: 'textgen',
        group: { id: 'mirostat_block_ooba', label: 'Mirostat' },
    },
    {
        id: 'mirostat_tau_textgenerationwebui',
        setting: 'preset.textgenerationwebui/mirostat_tau',
        kind: 'range',
        label: 'Mirostat Tau',
        min: 0,
        max: 20,
        step: 0.01,
        family: 'textgen',
        group: { id: 'mirostat_block_ooba', label: 'Mirostat' },
    },
    {
        id: 'mirostat_eta_textgenerationwebui',
        setting: 'preset.textgenerationwebui/mirostat_eta',
        kind: 'range',
        label: 'Mirostat Eta',
        min: 0,
        max: 1,
        step: 0.01,
        family: 'textgen',
        group: { id: 'mirostat_block_ooba', label: 'Mirostat' },
    },
    {
        id: 'grammar_string_textgenerationwebui',
        setting: 'preset.textgenerationwebui/grammar_string',
        kind: 'text',
        label: 'Grammar String',
        tip: "GBNF or EBNF, depends on the backend in use. If you're using this you should know which.",
        family: 'textgen',
        group: { id: 'grammar_block_ooba', label: 'Grammar String' },
    },
    {
        id: 'tabby_json_schema',
        setting: 'preset.textgenerationwebui/json_schema',
        kind: 'json',
        label: 'JSON Schema',
        family: 'textgen',
        group: { id: 'json_schema_block', label: 'JSON Schema' },
    },
    {
        id: 'json_schema_allow_empty_textgenerationwebui',
        setting: 'preset.textgenerationwebui/json_schema_allow_empty',
        kind: 'checkbox',
        label: 'Allow empty schema objects',
        family: 'textgen',
        group: { id: 'json_schema_block', label: 'JSON Schema' },
    },
    {
        id: 'num_beams_textgenerationwebui',
        setting: 'preset.textgenerationwebui/num_beams',
        kind: 'range',
        label: '# of Beams',
        tip: 'The number of sequences generated at each step with Beam Search.',
        min: 1,
        max: 20,
        step: 1,
        family: 'textgen',
        group: { id: 'beamSearchBlock', label: 'Beam search' },
    },
    {
        id: 'length_penalty_textgenerationwebui',
        setting: 'preset.textgenerationwebui/length_penalty',
        kind: 'range',
        label: 'Length Penalty',
        tip: 'Penalize sequences based on their length.',
        min: -5,
        max: 5,
        step: 0.1,
        family: 'textgen',
        group: { id: 'beamSearchBlock', label: 'Beam search' },
    },
    {
        id: 'early_stopping_textgenerationwebui',
        setting: 'preset.textgenerationwebui/early_stopping',
        kind: 'checkbox',
        label: 'Early Stopping',
        tip: "Controls the stopping condition for beam search. If checked, the generation stops as soon as there are '# of Beams' sequences. If not checked, a heuristic is applied and the generation is stopped when it's very unlikely to find better candidates.",
        family: 'textgen',
        group: { id: 'beamSearchBlock', label: 'Beam search' },
    },
    {
        id: 'penalty_alpha_textgenerationwebui',
        setting: 'preset.textgenerationwebui/penalty_alpha',
        kind: 'range',
        label: 'Penalty Alpha',
        tip: 'Strength of the Contrastive Search regularization term. Set to 0 to disable CS',
        min: 0,
        max: 5,
        step: 0.05,
        family: 'textgen',
        group: { id: 'contrastiveSearchBlock', label: 'Contrastive search' },
    },
    {
        id: 'do_sample_textgenerationwebui',
        setting: 'preset.textgenerationwebui/do_sample',
        kind: 'checkbox',
        label: 'Do Sample',
        family: 'textgen',
    },
    {
        id: 'add_bos_token_textgenerationwebui',
        setting: 'preset.textgenerationwebui/add_bos_token',
        kind: 'checkbox',
        label: 'Add BOS Token',
        tip: 'Add the bos_token to the beginning of prompts. Disabling this can make the replies more creative',
        family: 'textgen',
    },
    {
        id: 'ban_eos_token_textgenerationwebui',
        setting: 'preset.textgenerationwebui/ban_eos_token',
        kind: 'checkbox',
        label: 'Ban EOS Token',
        tip: 'Ban the eos_token. This forces the model to never end the generation prematurely',
        family: 'textgen',
    },
    {
        id: 'ignore_eos_token_textgenerationwebui',
        setting: 'preset.textgenerationwebui/ignore_eos_token',
        kind: 'checkbox',
        label: 'Ignore EOS Token',
        tip: 'Ignore the EOS Token even if it generates.',
        family: 'textgen',
    },
    {
        id: 'skip_special_tokens_textgenerationwebui',
        setting: 'preset.textgenerationwebui/skip_special_tokens',
        kind: 'checkbox',
        label: 'Skip Special Tokens',
        family: 'textgen',
    },
    {
        id: 'include_reasoning_textgenerationwebui',
        setting: 'text/include_reasoning',
        kind: 'checkbox',
        label: 'Request model reasoning',
        family: 'textgen',
    },
    {
        id: 'temperature_last_textgenerationwebui',
        setting: 'preset.textgenerationwebui/temperature_last',
        kind: 'checkbox',
        label: 'Temperature Last',
        tip: 'Temperature_Last_desc',
        family: 'textgen',
    },
    {
        id: 'speculative_ngram_textgenerationwebui',
        setting: 'preset.textgenerationwebui/speculative_ngram',
        kind: 'checkbox',
        label: 'Speculative Ngram',
        tip: 'Use a different speculative decoding method without a draft model',
        family: 'textgen',
    },
    {
        id: 'spaces_between_special_tokens_textgenerationwebui',
        setting: 'preset.textgenerationwebui/spaces_between_special_tokens',
        kind: 'checkbox',
        label: 'Spaces Between Special Tokens',
        family: 'textgen',
    },
    {
        id: 'seed_textgenerationwebui',
        setting: 'text/seed',
        kind: 'number',
        label: 'Seed',
        tip: 'Seed_desc',
        min: -1,
        family: 'textgen',
    },
    {
        id: 'send_banned_tokens_textgenerationwebui',
        setting: 'text/send_banned_tokens',
        kind: 'checkbox',
        label: 'Banned Tokens',
        family: 'textgen',
    },
    {
        id: 'global_banned_tokens_textgenerationwebui',
        setting: 'text/global_banned_tokens',
        kind: 'text',
        label: 'Global list',
        family: 'textgen',
    },
    {
        id: 'banned_tokens_textgenerationwebui',
        setting: 'preset.textgenerationwebui/banned_tokens',
        kind: 'text',
        label: 'Banned Tokens',
        tip: 'LLaMA / Mistral / Yi models only',
        family: 'textgen',
    },
    {
        id: 'guidance_scale_textgenerationwebui',
        setting: 'preset.textgenerationwebui/guidance_scale',
        kind: 'range',
        label: 'Scale',
        min: 0.1,
        max: 4,
        step: 0.05,
        family: 'textgen',
        group: { id: 'cfg_block_ooba', label: 'CFG' },
    },
    {
        id: 'negative_prompt_textgenerationwebui',
        setting: 'preset.textgenerationwebui/negative_prompt',
        kind: 'text',
        label: 'Negative Prompt',
        tip: 'Used if CFG Scale is unset globally, per chat or character',
        family: 'textgen',
        group: { id: 'cfg_block_ooba', label: 'CFG' },
    },
    {
        id: 'amount_gen',
        setting: 'amount_gen',
        kind: 'range',
        label: 'Response length (tokens)',
        min: 16,
        max: 2048,
        step: 1,
        family: 'common',
        limits: 'response',
    },
    {
        id: 'max_context',
        setting: 'max_context',
        kind: 'range',
        label: 'Context size (tokens)',
        min: 512,
        max: 8192,
        step: 64,
        family: 'common',
        limits: 'context',
    },
    {
        id: 'max_context_unlocked',
        setting: 'max_context_unlocked',
        kind: 'checkbox',
        label: 'Unlocked',
        family: 'common',
    },
    {
        id: 'streaming_textgenerationwebui',
        setting: 'text/streaming',
        kind: 'checkbox',
        label: 'Streaming',
        family: 'common',
    },
    {
        id: 'streaming_kobold',
        setting: 'kobold/streaming',
        kind: 'checkbox',
        label: 'Streaming',
        family: 'common',
    },
    {
        id: 'streaming_novel',
        setting: 'novel/streaming',
        kind: 'checkbox',
        label: 'Streaming',
        family: 'common',
    },
    {
        id: 'wi_scan_depth',
        setting: 'world_info/depth',
        kind: 'number',
        label: 'Scan depth (messages)',
        tip: 'How many of the newest messages are scanned for keys.',
        min: 0,
        max: 1000,
        step: 1,
        whole: true,
        family: 'worldInfo',
    },
    {
        id: 'wi_budget',
        setting: 'world_info/budget',
        kind: 'number',
        label: 'Budget (% of context)',
        tip: 'Entries past this share of the context are left out.',
        min: 1,
        max: 100,
        step: 1,
        whole: true,
        family: 'worldInfo',
    },
    {
        id: 'wi_budget_cap',
        setting: 'world_info/budget_cap',
        kind: 'number',
        label: 'Budget cap (tokens)',
        tip: 'A token limit on top of the percentage. 0 for no cap.',
        min: 0,
        max: 65536,
        step: 1,
        whole: true,
        family: 'worldInfo',
    },
    {
        id: 'wi_min_activations',
        setting: 'world_info/min_activations',
        kind: 'number',
        label: 'Min activations',
        tip: 'Keeps scanning older messages until this many entries activate or the budget is full. 0 to disable. Disables recursion.',
        min: 0,
        max: 100,
        step: 1,
        whole: true,
        excludes: 'world_info_settings.world_info_max_recursion_steps',
        family: 'worldInfo',
    },
    {
        id: 'wi_min_activations_depth_max',
        setting: 'world_info/min_activations_depth_max',
        kind: 'number',
        label: 'Max depth (messages)',
        tip: '0 for the whole chat.',
        min: 0,
        max: 100,
        step: 1,
        whole: true,
        family: 'worldInfo',
    },
    {
        id: 'wi_max_recursion_steps',
        setting: 'world_info/max_recursion_steps',
        kind: 'number',
        label: 'Max recursion steps',
        tip: '0 for no limit, 1 for no recursion, 2 for one round, and so on. Disables Min activations.',
        min: 0,
        max: 10,
        step: 1,
        whole: true,
        excludes: 'world_info_settings.world_info_min_activations',
        family: 'worldInfo',
    },
    {
        id: 'wi_character_strategy',
        setting: 'world_info/character_strategy',
        kind: 'select',
        label: 'Insertion strategy',
        tip: 'Chat and persona lorebooks always come first.',
        options: [
            { value: 0, label: 'Sorted evenly' },
            { value: 1, label: 'Character lore first' },
            { value: 2, label: 'Global lore first' },
        ],
        family: 'worldInfo',
    },
    {
        id: 'wi_include_names',
        setting: 'world_info/include_names',
        kind: 'checkbox',
        label: 'Include names',
        tip: 'Each message is scanned with its sender’s name in front.',
        family: 'worldInfo',
    },
    {
        id: 'wi_recursive',
        setting: 'world_info/recursive',
        kind: 'checkbox',
        label: 'Recursive scan',
        tip: 'The text of activated entries is scanned for more keys.',
        family: 'worldInfo',
    },
    {
        id: 'wi_case_sensitive',
        setting: 'world_info/case_sensitive',
        kind: 'checkbox',
        label: 'Case-sensitive',
        tip: '“Rose” won’t match “rose”.',
        family: 'worldInfo',
    },
    {
        id: 'wi_match_whole_words',
        setting: 'world_info/match_whole_words',
        kind: 'checkbox',
        label: 'Match whole words',
        tip: '“cat” won’t match “category”.',
        family: 'worldInfo',
    },
    {
        id: 'wi_use_group_scoring',
        setting: 'world_info/use_group_scoring',
        kind: 'checkbox',
        label: 'Use group scoring',
        tip: 'Within an inclusion group, only the entries with the most key matches can be picked.',
        family: 'worldInfo',
    },
    {
        id: 'wi_overflow_alert',
        setting: 'world_info/overflow_alert',
        kind: 'checkbox',
        label: 'Alert on overflow',
        tip: 'Shows a notice when entries were left out of the budget.',
        family: 'worldInfo',
    },
];

export const FIELDS: readonly Field[] = FIELD_ENTRIES.map(fieldOf);

export const SAMPLER_NAMES: readonly string[] = [
    ...new Set([
        ...FIELDS.flatMap((field) => (field.family === 'textgen' ? (field.samplers ?? []) : [])),
        'logit_bias',
        'sampler_order',
        'sampler_priority',
        'samplers',
        'samplers_priorities',
    ]),
].sort();

export const VIEW = 'settings';

// The levels settings are read and written at, broadest first: the defaults, then the cascade's levels from the user's
// to the tab's (docs/design/settings.md). A chat's owner is a character or a group, which share one position: a tab
// has at most one of them. Each preset is a level of its own, `preset:<key>`: one switched on where the cascade reads
// it, by default broader than the user's; one no level switches on broader than those, so it can be edited.
export const LEVELS = ['default', 'user', 'device', 'world', 'group', 'character', 'bookmarks', 'chat', 'tab'] as const;
export type PresetLevel = `preset:${string}`;
export type Level = (typeof LEVELS)[number] | PresetLevel;
// `from` is the broader end.
export type LevelRange = { from: Level; to: Level };

export const DEFAULT_RANGE: LevelRange = { from: 'default', to: 'user' };
export const FULL_RANGE: LevelRange = { from: 'default', to: 'tab' };

export const isPresetLevel = (level: string): level is PresetLevel => level.startsWith('preset:');
export const isLevel = (level: unknown): level is Level =>
    typeof level === 'string' && ((LEVELS as readonly string[]).includes(level) || isPresetLevel(level));

// Every level in its place, broadest first: the shipped levels, and each preset of `present` (broadest first) right
// below the level `present` has above it.
function placed(present: readonly Level[]): Level[] {
    const out: Level[] = [...LEVELS];
    let after: Level = 'default';
    for (const level of present) {
        if (isPresetLevel(level)) out.splice(out.indexOf(after) + 1, 0, level);
        after = level;
    }
    return out;
}

// A level's position among `present`'s, a character's and a group's the same; -1 for a preset `present` hasn't.
export const positionOf = (level: Level, present: readonly Level[] = []): number =>
    placed(present).indexOf(level === 'character' ? 'group' : level);

// The levels of `present` within `range`, in the order `present` gives them.
export const levelsIn = (range: LevelRange, present: readonly Level[]): Level[] => {
    const at = (level: Level) => positionOf(level, present);
    return present.filter((level) => at(range.from) <= at(level) && at(level) <= at(range.to));
};

// `range` with each end moved inward onto a level of `present` (broadest first, holding `default`); with none between
// its ends, both on the nearest present level below `to`. An end on a preset `present` hasn't is the default's.
export function rangeWithin(range: LevelRange, present: readonly Level[]): LevelRange {
    const at = (level: Level) => positionOf(level, present);
    const ends = {
        from: at(range.from) === -1 ? DEFAULT_RANGE.from : range.from,
        to: at(range.to) === -1 ? DEFAULT_RANGE.to : range.to,
    };
    const to = [...present].reverse().find((level) => at(level) <= at(ends.to)) ?? 'default';
    const from = present.find((level) => at(level) >= at(ends.from)) ?? to;
    return at(from) <= at(to) ? { from, to } : { from: to, to };
}

// A level a tab has; `name`: the device's, for the device level when it has a record, and a preset's; `on`, of a
// preset: whether the tab reads it.
export type PresentLevel = { level: Level; name: string | null; on?: boolean };

// The settings the page holds and shows outside the panel's fields, as the range resolves them: the connection settings
// by their paths in the page's settings; each template's values by its kind (`power_user.<kind>`, the context template's
// with its settings on `power_user`); NovelAI's and KoboldAI's settings; the chat and text completion settings; the
// theme's; and the key hashes of all these, which the page's saves are checked against.
export type HeldSettings = {
    connection: Record<string, unknown>;
    templates: Record<'instruct' | 'context' | 'sysprompt' | 'reasoning', Record<string, unknown>>;
    apis: Record<'nai_settings' | 'kai_settings', Record<string, unknown>>;
    // The chat and text completion settings, by key, but for the connection's.
    completions: Record<'oai_settings' | 'textgenerationwebui_settings', Record<string, unknown>>;
    // The theme's settings, by their keys in `power_user`.
    theme: Record<string, unknown>;
    hashes: Record<string, number>;
};

export type SettingsView = {
    // The levels the tab has, broadest first.
    levels: PresentLevel[];
    // Within `levels`.
    range: LevelRange;
    values: Record<string, unknown>;
    sources: Record<string, Exclude<Level, 'default'>>;
    counts: Partial<Record<Level, number>>;
    ranges: Record<string, Range>;
    api: { main: string; source: string; textgen: string };
    samplerSelects: Record<string, SamplerSelect>;
    held: HeldSettings;
};

export function samplerSelectOf(
    view: Pick<SettingsView, 'samplerSelects' | 'api'>,
    backend: string = view.api.textgen,
): SamplerSelect {
    return view.samplerSelects[backend] ?? { manual: false, visible: [] };
}

export const actions = {
    'settings.set': v.object({ path: v.string(), value: v.unknown() }),
    'settings.unset': v.object({ path: v.string() }),
    'settings.reset': v.object({ path: v.string() }),
    'settings.range': v.object({ from: v.custom<Level>(isLevel), to: v.custom<Level>(isLevel) }),
    // Switches a preset on or off at the range's top level; switched on, it is read before the presets that level
    // switched on before.
    'settings.switch': v.object({
        level: v.custom<PresetLevel>((level) => typeof level === 'string' && isPresetLevel(level)),
        on: v.boolean(),
    }),
    'settings.fitContext': v.object({ size: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    'settings.neutralize': v.object({}),
    'settings.samplers': v.object({
        backend: v.optional(v.string()),
        manual: v.optional(v.boolean()),
        visible: v.optional(v.array(v.picklist(SAMPLER_NAMES))),
    }),
    'settings.samplers.reset': v.object({ backend: v.optional(v.string()) }),
    'settings.samplers.import': v.record(v.string(), v.object({ manual: v.boolean(), visible: v.array(v.string()) })),
} satisfies ActionSchemas;

const byPath = new Map(FIELDS.map((field) => [field.path, field]));

export const fieldAt = (path: string): Field | undefined => byPath.get(path);

export function errorOf(field: Field, value: unknown, range: Range): string | null {
    switch (field.kind) {
        case 'range':
        case 'number': {
            if (typeof value !== 'number' || !Number.isFinite(value)) return `${field.label} must be a number.`;
            if (field.whole === true && !Number.isInteger(value)) return `${field.label} must be a whole number.`;
            if (range.min !== undefined && value < range.min) return `${field.label} must be at least ${range.min}.`;
            if (range.max !== undefined && value > range.max) return `${field.label} must be at most ${range.max}.`;
            return null;
        }
        case 'checkbox':
            return typeof value === 'boolean' ? null : `${field.label} must be on or off.`;
        case 'text':
            return typeof value === 'string' ? null : `${field.label} must be text.`;
        case 'json':
            return value === null || (typeof value === 'object' && !Array.isArray(value))
                ? null
                : `${field.label} must be a JSON object or empty.`;
        case 'select':
        case 'choice':
            return (field.options ?? []).some((option) => option.value === value)
                ? null
                : `${field.label} isn’t a valid choice.`;
    }
}
