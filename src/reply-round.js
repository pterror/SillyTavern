/**
 * Whether `message` is one of the round of replies that ends the chat, given that everything below it is. Shared with
 * the server, which generates the round again from its first reply.
 * @param {{ is_user?: boolean, is_system?: boolean, extra?: { gen_id?: number } }} message
 * @param {{ is_user?: boolean, is_system?: boolean, extra?: { gen_id?: number } }} last the chat's last message
 * @param {boolean} several whether several people are present; replies from before rounds were recorded are then one round
 */
export function inLastRound(message, last, several) {
    if (message.is_user || (message.is_system && several)) return false;
    if (message === last) return true;
    const round = last.extra?.gen_id;
    return message.extra?.gen_id === round && (several || round !== undefined);
}
