import { beforeEach, describe, expect, test } from '@jest/globals';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.document = /** @type {any} */ (window.document);
globalThis.HTMLInputElement = /** @type {any} */ (window.HTMLInputElement);
globalThis.HTMLTextAreaElement = /** @type {any} */ (window.HTMLTextAreaElement);
globalThis.$ = /** @type {any} */ (() => ({ on: () => {} }));

const { initCharInfoTabDimming, refreshCharInfoTabDimming } = await import('../public/scripts/char-info-tab-dimming.js');

const TABS = {
    creatorNotes: 'creator_notes_textarea',
    description: 'description_textarea',
    greeting: 'greeting_field',
    mainPrompt: 'system_prompt_textarea',
    postHistoryInstructions: 'post_history_instructions_textarea',
    personality: 'personality_textarea',
    scenario: 'scenario_pole',
    characterNote: 'depth_prompt_prompt',
    exampleMessages: 'mes_example_textarea',
};

/** @param {Partial<Record<keyof typeof TABS, string>>} values */
function show(values) {
    document.body.innerHTML = `<div id="charInfoTabs">${Object.keys(TABS).map(tab => `<label class="tab-title"><input type="radio" name="charInfoTabs_tab" value="${tab}"></label>`).join('')}</div>`
        + Object.values(TABS).map(id => `<textarea id="${id}"></textarea>`).join('');
    for (const [tab, id] of Object.entries(TABS)) {
        /** @type {HTMLTextAreaElement} */ (document.getElementById(id)).value = values[tab] ?? '';
    }
    refreshCharInfoTabDimming();
    return Object.keys(TABS).filter(tab => document.querySelector(`input[value="${tab}"]`).parentElement.classList.contains('tab-empty'));
}

describe('character info tab dimming', () => {
    beforeEach(() => initCharInfoTabDimming(() => false));

    test('dims exactly the tabs whose field is empty', () => {
        expect(show({})).toEqual(Object.keys(TABS));
        expect(show(Object.fromEntries(Object.keys(TABS).map(tab => [tab, 'text'])))).toEqual([]);
        expect(show({ ...Object.fromEntries(Object.keys(TABS).map(tab => [tab, 'text'])), scenario: '' })).toEqual(['scenario']);
    });

    test('treats a whitespace-only field as filled', () => {
        expect(show({ description: ' ' })).not.toContain('description');
    });

    test('keeps the greeting tab bright while another greeting has text', () => {
        initCharInfoTabDimming(() => true);
        expect(show({})).not.toContain('greeting');
    });
});
