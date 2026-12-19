/**
 * @param {string} text
 * @returns {string}
 */
function editorText(text) {
    return text.replace(/\r\n?/g, '\n');
}

/** @type {Record<string, (character: Record<string, any>) => string>} */
const TOKEN_COUNTED_FIELDS = {
    '#character_name_pole': character => String(character.name ?? ''),
    '#description_textarea': character => String(character.description ?? ''),
    '#personality_textarea': character => String(character.personality ?? ''),
    '#scenario_pole': character => String(character.scenario ?? ''),
    '#mes_example_textarea': character => String(character.mes_example ?? ''),
    '#system_prompt_textarea': character => String(character.data?.system_prompt || ''),
    '#post_history_instructions_textarea': character => String(character.data?.post_history_instructions || ''),
    '#depth_prompt_prompt': character => String(character.data?.extensions?.depth_prompt?.prompt ?? ''),
    '#creator_notes_textarea': character => String(character.data?.creator_notes || character.creatorcomment || ''),
};

/**
 * @param {string} formId
 * @returns {boolean}
 */
export function isTokenCountedCardField(formId) {
    return Object.hasOwn(TOKEN_COUNTED_FIELDS, formId);
}

/**
 * @param {Record<string, any>} character
 * @param {string} formId One for which isTokenCountedCardField() is true
 * @returns {string}
 */
export function tokenCountedCardFieldValue(character, formId) {
    return TOKEN_COUNTED_FIELDS[formId](character);
}

/**
 * Texts the editor token-counts: every TOKEN_COUNTED_FIELDS value, then every greeting, since the editor can show any of them.
 * @param {Record<string, any>} character Full card, not shallow
 * @param {string[]} greetings In the greetings model's order
 * @returns {string[]}
 */
export function cardTokenTexts(character, greetings) {
    return [
        ...Object.values(TOKEN_COUNTED_FIELDS).map(read => read(character)),
        ...greetings.map(text => String(text ?? '')),
    ].map(editorText);
}
