// How a reply ends when nothing went wrong, as Google and OpenAI-style services say it.
const FINISHED = ['stop', 'tool_calls', 'function_call'];

/**
 * Tells on the console why a reply was blocked or cut off. Nothing else shows it.
 * @param {string} service
 * @param {string} model
 */
export function replyLog(service, model) {
    /** @type {string | null} */
    let ended = null;
    /** @type {string | null} */
    let blocked = null;
    return {
        /** @param {any} json a whole reply, or a piece of a streamed one, as Google or an OpenAI-style service sends it */
        saw(json) {
            ended = json?.candidates?.[0]?.finishReason ?? json?.choices?.[0]?.finish_reason ?? ended;
            blocked = json?.promptFeedback?.blockReason ?? blocked;
        },
        end() {
            if (blocked !== null) console.warn(`[reply] ${service}, ${model}: prompt blocked, ${blocked}`);
            else if (ended !== null && !FINISHED.includes(String(ended).toLowerCase())) console.warn(`[reply] ${service}, ${model}: reply cut off, ${ended}`);
        },
    };
}
