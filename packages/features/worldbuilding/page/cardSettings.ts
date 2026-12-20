import type { CardSettings, EntrySettings } from '../protocol.ts';
import { LOGICS, WHERES } from './EntrySettings.tsx';
import { fill } from './format.ts';

const IN_CHAT: EntrySettings['position'] = 4;

export const positionLabel = (
    cardSettings: Pick<CardSettings, 'position' | 'depth'>,
    t: (text: string) => string,
): string => {
    if (cardSettings.position === IN_CHAT) return fill(t('At depth ${0}'), String(cardSettings.depth));
    const where = WHERES.find((one) => one.position === cardSettings.position);
    return where ? t(where.label) : t('Outlet');
};

// Keys that are not names.
export const triggersOf = (keys: string[], names: string[]): string[] => keys.filter((key) => !names.includes(key));

// Card label: trigger keys, then secondary keys with their logic.
export const triggersLabel = (keys: string[], cardSettings: CardSettings, t: (text: string) => string): string => {
    if (cardSettings.status === 'always') return t('Constant');
    const first = keys.length === 0 ? t('No keys') : keys.join(', ');
    if (cardSettings.keysecondary.length === 0) return first;
    const logic = LOGICS.find((one) => one.value === cardSettings.selectiveLogic)?.label ?? '';
    return `${first} + ${t(logic).toLowerCase()} ${cardSettings.keysecondary.join(', ')}`;
};

// Toggles on/off; off is upstream's `disable`.
export const switched = (cardSettings: CardSettings): Partial<EntrySettings> => ({
    disable: cardSettings.status !== 'never',
});
