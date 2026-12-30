/**
 * Tells on the console, in one line per reply, what reasoning was asked for and what came back. Never any text of the
 * prompt or the reply.
 * @param {string} service
 * @param {any} asked the generation request (`include_reasoning`, `reasoning_effort`, `model`)
 * @param {unknown} sent what the service was sent about reasoning
 */
export function replyLog(service, asked, sent) {
    let text = 0;
    let reasoning = 0;
    /** @type {number | null} */
    let tokens = null;
    /** @type {string | null} */
    let ended = null;
    /** @type {string | null} */
    let blocked = null;
    const lengthOf = (/** @type {unknown} */ value) => (typeof value === 'string' ? value.length : 0);
    return {
        /** @param {any} json a whole reply, or a piece of a streamed one, as Google or an OpenAI-style service sends it */
        saw(json) {
            const candidate = json?.candidates?.[0];
            for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
                if (part?.thought) reasoning += lengthOf(part.text);
                else text += lengthOf(part?.text);
            }
            const choice = json?.choices?.[0];
            const message = choice?.delta ?? choice?.message;
            text += lengthOf(message?.content ?? choice?.text);
            reasoning += lengthOf(message?.reasoning_content ?? message?.reasoning);
            ended = candidate?.finishReason ?? choice?.finish_reason ?? ended;
            blocked = json?.promptFeedback?.blockReason ?? blocked;
            tokens = json?.usageMetadata?.thoughtsTokenCount ?? json?.usage?.completion_tokens_details?.reasoning_tokens ?? tokens;
        },
        end() {
            console.info([
                `[reply] ${service}, ${asked.model}.`,
                `Request model reasoning: ${asked.include_reasoning ? 'on' : 'off'}, effort: ${asked.reasoning_effort ?? 'auto'}, sent as ${JSON.stringify(sent) ?? 'nothing'}.`,
                `Got ${reasoning} characters of reasoning${tokens === null ? '' : ` (${tokens} tokens spent on it)`} and ${text} of text.`,
                blocked === null ? `Ended: ${ended ?? 'no reason given'}.` : `Prompt blocked: ${blocked}.`,
            ].join(' '));
        },
    };
}
