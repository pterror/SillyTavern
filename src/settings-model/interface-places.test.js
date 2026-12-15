import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { PLACES, SETTINGS } from '../../packages/areas/settings/settings-index.js';
import { membersOf, touchedBy } from './interface-places.js';
import * as BACKGROUNDS from '@st/backgrounds/protocol';
import * as PERSONAS from '@st/personas/protocol';

const names = Object.keys(SETTINGS);
const shipped = (/** @type {string} */ name) => ({ ...SETTINGS[name], name });
const text = (/** @type {string[]} */ list) => list.map(name => `text/${name}`);

// What each panel showed when its fields were listed by hand, in that order.
const PANELS = {
    commonLengths: ['amount_gen', 'text/streaming', 'kobold/streaming', 'novel/streaming', 'max_context', 'max_context_unlocked'],
    ccContext: ['chat/max_context_unlocked', 'chat/openai_max_context', 'chat/openai_max_tokens', 'chat/n'],
    ccSamplers: ['chat/stream_openai', 'chat/temperature', 'chat/frequency_penalty', 'chat/presence_penalty', 'chat/top_k', 'chat/top_p', 'chat/repetition_penalty', 'chat/min_p', 'chat/top_a'],
    ccUtility: ['chat/impersonation_prompt', 'chat/wi_format', 'chat/group_nudge_prompt', 'chat/new_group_chat_prompt', 'chat/continue_nudge_prompt', 'chat/send_if_empty', 'chat/seed'],
    ccOptions: ['chat/names_behavior', 'chat/continue_postfix', 'chat/continue_prefill', 'chat/squash_system_messages', 'chat/use_sysprompt', 'chat/enable_web_search', 'chat/function_calling', 'chat/tool_call_recurse_limit', 'chat/tool_reasoning_mode', 'chat/media_inlining', 'chat/inline_image_quality', 'chat/request_images', 'chat/request_image_resolution', 'chat/request_image_aspect_ratio', 'chat/show_thoughts', 'chat/reasoning_effort', 'chat/verbosity', 'chat/assistant_impersonation'],
    tgTop: ['text/n'],
    tgSamplers: text(['temp', 'top_k', 'top_p', 'typical_p', 'min_p', 'top_a', 'tfs', 'epsilon_cutoff', 'nsigma', 'min_keep', 'eta_cutoff', 'rep_pen', 'rep_pen_range', 'rep_pen_slope', 'rep_pen_decay', 'encoder_rep_pen', 'freq_pen', 'presence_pen', 'no_repeat_ngram_size', 'skew', 'min_length', 'max_tokens_second', 'adaptive_target', 'adaptive_decay', 'smoothing_factor', 'smoothing_curve', 'xtc_threshold', 'xtc_probability', 'dry_multiplier', 'dry_base', 'dry_allowed_length', 'dry_penalty_last_n', 'dry_sequence_breakers', 'dynatemp', 'min_temp', 'max_temp', 'dynatemp_exponent', 'mirostat_mode', 'mirostat_tau', 'mirostat_eta', 'grammar_string', 'json_schema', 'json_schema_allow_empty', 'num_beams', 'length_penalty', 'early_stopping', 'penalty_alpha', 'do_sample', 'add_bos_token', 'ban_eos_token', 'ignore_eos_token', 'skip_special_tokens', 'include_reasoning', 'temperature_last', 'speculative_ngram', 'spaces_between_special_tokens', 'seed', 'send_banned_tokens', 'global_banned_tokens', 'banned_tokens']),
    tgCfg: ['text/guidance_scale', 'text/negative_prompt'],
    worldInfo: ['world_info/depth', 'world_info/include_names', 'world_info/case_sensitive', 'world_info/match_whole_words', 'world_info/use_group_scoring', 'world_info/budget', 'world_info/budget_cap', 'world_info/character_strategy', 'world_info/overflow_alert', 'world_info/recursive', 'world_info/max_recursion_steps', 'world_info/min_activations', 'world_info/min_activations_depth_max'],
};

test('each panel\'s place covers the settings it showed, in its order', () => {
    const members = membersOf(PLACES, names, shipped);
    for (const [id, shown] of Object.entries(PANELS)) assert.deepEqual(members[id], shown, id);
    const drawer = Object.entries(PANELS).filter(([id]) => id !== 'worldInfo').flatMap(([, shown]) => shown);
    assert.deepEqual(new Set(members.aiResponse), new Set(drawer));
    assert.deepEqual(members.backgrounds, names.filter(name => name.startsWith('background/')));
    assert.deepEqual(members.personas, ['persona', 'persona/sort_order', 'persona/tile_size']);
});

test('the Backgrounds and Personas pages\' options are settings of the values those pages take', () => {
    const values = (/** @type {string} */ name) => SETTINGS[name].options?.map(option => option.value);
    assert.deepEqual(values('background/fitting'), [...BACKGROUNDS.FITTINGS]);
    assert.deepEqual(values('background/sort_order'), [...BACKGROUNDS.SORT_ORDERS]);
    assert.deepEqual([SETTINGS['background/tile_size'].min, SETTINGS['background/tile_size'].max], [BACKGROUNDS.TILE_SIZE.min, BACKGROUNDS.TILE_SIZE.max]);
    assert.deepEqual(values('persona/sort_order'), [...PERSONAS.SORT_ORDERS]);
    assert.deepEqual([SETTINGS['persona/tile_size'].min, SETTINGS['persona/tile_size'].max], [PERSONAS.TILE_SIZE.min, PERSONAS.TILE_SIZE.max]);
    const paths = (/** @type {string} */ prefix) => names.filter(name => name.startsWith(prefix)).map(name => SETTINGS[name].page?.[0]);
    for (const field of BACKGROUNDS.OPTION_FIELDS) assert.ok(paths('background/').includes(`background.${field}`), field);
    for (const field of PERSONAS.OPTION_FIELDS) assert.ok(paths('persona/').includes(`personas.${field}`), field);
});

test('a statement of metadata moves a setting between places', () => {
    const metaOf = (/** @type {string} */ name) => (name === 'chat/seed' ? { ...shipped(name), category: 'sampling' } : shipped(name));
    const members = membersOf(PLACES, names, metaOf);
    assert.ok(!members.ccUtility.includes('chat/seed'));
    assert.equal(members.ccSamplers.at(-1), 'chat/seed');
});

test('a level touches the places with a setting one of its statements is about', () => {
    const members = membersOf(PLACES, names, shipped);
    const touching = touchedBy({
        'preset:warm': [{ set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 1.2 }],
        'preset:look': [{ set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'a.png' }],
        'preset:all': [{ set: { key: 'family', equals: 'worldInfo' }, aspect: 'value', value: 1 }],
        user: [],
    }, members, shipped);
    assert.deepEqual(touching['preset:warm'], ['ccSamplers', 'aiResponse']);
    assert.deepEqual(touching['preset:look'], ['backgrounds']);
    assert.deepEqual(touching['preset:all'], ['worldInfo']);
    assert.deepEqual(touching.user, []);
});

test('a level switching another on touches the places that level touches', () => {
    const members = membersOf(PLACES, names, shipped);
    const touching = touchedBy({
        'preset:look': [{ set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'a.png' }],
        'preset:both': [{ set: true, aspect: 'on:preset:look', value: true }, { set: true, aspect: 'on:preset:gone', value: true }],
        'preset:loop': [{ set: true, aspect: 'on:preset:loop', value: true }],
    }, members, shipped);
    assert.deepEqual(touching['preset:both'], ['backgrounds']);
    assert.deepEqual(touching['preset:loop'], []);
});
