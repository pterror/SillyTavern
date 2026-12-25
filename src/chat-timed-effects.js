import { isSystemChatItem } from '../public/scripts/core-chat-predicates.js';
import { TIMED, heldUnder, timedKey } from './held.js';
import { TYPE } from './library-codes.js';
import { HELD_EFFECTS, noTimedEffects, timedEffect } from './world-info/timed-effects.js';
import { entryObject } from './world-info-engine.js';

/**
 * @typedef {import('./world-info/timed-effects.js').HeldEffect} HeldEffect
 * @typedef {import('./world-info/timed-effects.js').TimedEffect} TimedEffect
 * @typedef {import('./world-info/timed-effects.js').TimedEffects} TimedEffects
 * @typedef {import('./chat-engine.js').StateOp} StateOp
 */

/**
 * @param {Record<string, any>[]} messages
 */
export function scannedMessageCount(messages) {
    return messages.filter(message => !isSystemChatItem(message)).length;
}

const valueOf = (/** @type {TimedEffect} */ { start, end, protected: isProtected }) => ({ start, end, protected: isProtected });

const isSame = (/** @type {TimedEffect} */ a, /** @type {TimedEffect} */ b) => a.start === b.start && a.end === b.end && a.protected === b.protected;

/**
 * The timed effects a point holds.
 * @param {any} store the engine's
 * @param {import('./held.js').Point} point
 * @returns {Promise<TimedEffects>}
 */
export async function timedEffectsAt(store, point) {
    const effects = noTimedEffects();
    for (const { field, json } of await heldUnder(store, point, TIMED)) {
        const [effect, entry] = field.slice(TIMED.length).split(':');
        if (Object.hasOwn(effects, effect)) effects[/** @type {HeldEffect} */ (effect)].set(entry, JSON.parse(json));
    }
    return effects;
}

/**
 * What to write at a point that holds `before` so that it holds `after`.
 * @param {TimedEffects} before
 * @param {TimedEffects} after
 * @returns {StateOp[]}
 */
export function timedEffectChanges(before, after) {
    /** @type {StateOp[]} */
    const changes = [];
    for (const effect of HELD_EFFECTS) {
        for (const entry of before[effect].keys()) {
            if (!after[effect].has(entry)) changes.push({ key: timedKey(effect, entry) });
        }
        for (const [entry, now] of after[effect]) {
            const had = before[effect].get(entry);
            if (!had || !isSame(had, now)) changes.push({ key: timedKey(effect, entry), value: valueOf(now) });
        }
    }
    return changes;
}

/**
 * The change that starts or ends an effect because the user asked for it. Null when the entry has no such effect to start.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {{ entry: bigint, effect: HeldEffect, active: boolean, start: number }} p `entry`: its own id, not that of its
 *   place in a lorebook; `start`: messages scanned now (`scannedMessageCount`)
 * @returns {Promise<StateOp | null>}
 */
export async function timedEffectChange(lib, { entry, effect, active, start }) {
    const key = timedKey(effect, entry);
    if (!active) return { key };
    const [stored] = await lib.entities([entry]);
    if (!stored || stored.type !== TYPE.entry || stored.binned) return null;
    const duration = Number(/** @type {Record<string, any>} */ (entryObject(stored))[effect]);
    return duration > 0 ? { key, value: valueOf(timedEffect(start, duration)) } : null;
}
