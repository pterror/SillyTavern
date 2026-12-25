/**
 * @typedef {'sticky' | 'cooldown'} HeldEffect effects a point holds; `delay` follows from the length of the chat
 * @typedef {HeldEffect | 'delay'} TimedEffectType
 * @typedef {{ start: number, end: number, protected: boolean }} TimedEffect `start` and `end` count scanned messages;
 *   one that isn't protected ends when the chat is cut back to `start` or before
 * @typedef {Record<HeldEffect, Map<string, TimedEffect>>} TimedEffects by entry id
 * @typedef {{ id: string, sticky?: number | null, cooldown?: number | null, delay?: number | null }} TimedEntry
 */

/** @type {readonly HeldEffect[]} */
export const HELD_EFFECTS = Object.freeze(['sticky', 'cooldown']);

/** @returns {TimedEffects} */
export const noTimedEffects = () => ({ sticky: new Map(), cooldown: new Map() });

/**
 * @param {number} start messages scanned now
 * @param {number} duration in messages
 * @param {boolean} [isProtected]
 * @returns {TimedEffect}
 */
export const timedEffect = (start, duration, isProtected = false) => ({ start, end: start + Number(duration), protected: isProtected });

export class WorldInfoTimedEffects {
    #length;
    #entries;
    #isDryRun;
    /** @type {Record<TimedEffectType, Set<string>>} */
    #active = { sticky: new Set(), cooldown: new Set(), delay: new Set() };

    /**
     * @param {string[]} chat
     * @param {TimedEntry[]} entries
     * @param {TimedEffects} [held] not changed; `held` of the instance has what applies afterwards
     * @param {boolean} [isDryRun]
     */
    constructor(chat, entries, held = noTimedEffects(), isDryRun = false) {
        this.#length = chat.length;
        this.#entries = new Map(entries.map(entry => [entry.id, entry]));
        this.#isDryRun = isDryRun;
        /** @type {TimedEffects} */
        this.held = { sticky: new Map(held.sticky), cooldown: new Map(held.cooldown) };
    }

    /**
     * @param {HeldEffect} type
     * @param {(entry: TimedEntry) => void} [onEnded]
     */
    #check(type, onEnded) {
        const effects = this.held[type];
        for (const [id, effect] of [...effects]) {
            const entry = this.#entries.get(id);
            const ended = this.#length >= effect.end;
            if (this.#length <= effect.start && !effect.protected) effects.delete(id);
            else if (entry && !entry[type]) effects.delete(id);
            else if (ended) {
                effects.delete(id);
                if (entry) onEnded?.(entry);
            } else if (entry) this.#active[type].add(id);
        }
    }

    checkTimedEffects() {
        if (!this.#isDryRun) {
            this.#check('sticky', entry => {
                if (!entry.cooldown) return;
                this.held.cooldown.set(entry.id, timedEffect(this.#length, entry.cooldown, true));
            });
            this.#check('cooldown');
        }
        for (const entry of this.#entries.values()) {
            if (entry.delay && this.#length < entry.delay) this.#active.delay.add(entry.id);
        }
    }

    /**
     * Starts the effects of entries that came up and don't have them yet.
     * @param {TimedEntry[]} activated
     */
    setTimedEffects(activated) {
        if (this.#isDryRun) return;
        for (const entry of activated) {
            for (const type of HELD_EFFECTS) {
                const duration = entry[type];
                if (duration && !this.held[type].has(entry.id)) this.held[type].set(entry.id, timedEffect(this.#length, duration));
            }
        }
    }

    /**
     * @param {TimedEffectType} type
     * @param {{ id: string }} entry
     */
    isEffectActive(type, entry) {
        return this.#active[type].has(entry.id);
    }
}
