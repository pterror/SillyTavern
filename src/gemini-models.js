// What a Gemini model takes, by its name. Only the models that differ from the current ones are named: one that isn't
// known here is a newer one, and is taken to do as the current ones do.
// https://ai.google.dev/gemini-api/docs/thinking, https://ai.google.dev/gemini-api/docs/latest-model

/**
 * Gemini 3 or later, under any name.
 * @param {string} model
 */
export const isGemini3OrLater = model => /^gemini-/.test(model) && !/^gemini-([12][.-]|exp|robotics-er-1|live-2)/.test(model);

/**
 * Takes no temperature, top P or top K, and no reply that begins with a model turn: 3.5 Flash-Lite, and 3.6 and later.
 * @param {string} model
 */
export const isGemini36OrLater = model => isGemini3OrLater(model) && (!/^gemini-3(\.[0-5])?-/.test(model) || /^gemini-3\.5-flash-lite/.test(model));

/** @param {string} model */
export const isGeminiImageModel = model => isGemini3OrLater(model) && /-image|banana/.test(model);

/**
 * Takes `thinkingConfig`.
 * @param {string} model
 */
export const isGeminiThinkingModel = model => (isGemini3OrLater(model) && !/-(tts|live|embedding|audio)/.test(model)) || (/^gemini-2\.5-(flash|pro)/.test(model) && !/-image/.test(model));
