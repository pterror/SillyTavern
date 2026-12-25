/**
 * Replies the server generates in the shown chat, whoever asked for them: this tab's are shown as they come, and any can
 * be stopped.
 */
import { is_send_press, reloadCurrentChat } from '../script.js';
import { chat } from './chat-state.js';
import { eventSource, event_types } from './events.js';
import { joinRound } from './generation.js';
import { wasBegunHere } from './generation-stop.js';
import { showSpeaking } from './group-chats.js';
import { newUi } from './new-ui-page.js';

/** @typedef {import('@st/replies/protocol').RunningRound} RunningRound */

/** @type {RunningRound[]} */
let running = [];
/** This tab's rounds that couldn't be shown as they came; their replies are read when they end. @type {Set<string>} */
const missed = new Set();

const isElsewhere = (/** @type {RunningRound} */ { id, asked }) => !wasBegunHere(id) && !wasBegunHere(asked);

/** @param {RunningRound} round */
const goesUnderChat = ({ type, after }) => type === 'normal' && after === (chat[chat.length - 1]?.node_id ?? null);

function follow() {
    const elsewhere = running.filter(isElsewhere);
    const stop = document.getElementById('mes_stop_elsewhere');
    if (stop) stop.style.display = elsewhere.length ? 'flex' : 'none';
    if (is_send_press) return;
    const ours = elsewhere.filter(round => round.here);
    const joined = ours.find(goesUnderChat);
    if (joined) {
        missed.delete(joined.id);
        joinRound(joined.id, joined.turn).catch(error => console.error('Could not show the reply being generated:', error));
        return;
    }
    for (const { id } of ours) missed.add(id);
    const ended = [...missed].filter(id => !running.some(round => round.id === id));
    for (const id of ended) missed.delete(id);
    if (ended.length) void reloadCurrentChat();
}

/** @type {import('@st/replies/old-page').OldPage} */
export const repliesOldPage = {
    running({ rounds, automatic }) {
        running = rounds;
        const shown = rounds.find(round => round.here) ?? rounds[0];
        showSpeaking(shown ? [...(shown.speaker ? [shown.speaker.avatar] : []), ...shown.waiting] : [], automatic);
        follow();
    },
};

export function initRunningRounds() {
    eventSource.on(event_types.GENERATION_ENDED, follow);
    eventSource.on(event_types.CHAT_CHANGED, () => {
        missed.clear();
        follow();
    });
    document.getElementById('mes_stop_elsewhere')?.addEventListener('click', async () => {
        for (const { id } of running.filter(isElsewhere)) {
            const error = await newUi().replies.stop(id);
            if (error !== null) toastr.info(error);
        }
    });
}
