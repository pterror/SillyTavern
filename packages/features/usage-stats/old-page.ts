import type { StatsOf } from './protocol.ts';

export type OldPage = {
    // Id of the character open in the character panel.
    currentCharacter(): string | null;
    failed(message: string): void;
};

// The old page's buttons, as far as this reads them: an element's click listeners.
type Clickable = {
    addEventListener(type: 'click', listener: () => void): void;
    removeEventListener(type: 'click', listener: () => void): void;
};

export type Buttons = { character: Clickable };

// Wires the old page's button to show the current character's stats. `show` resolves to an error message, or null.
// Returns an unsubscribe function.
export function listenToButtons(
    buttons: Buttons,
    old: OldPage,
    show: (of: StatsOf) => Promise<string | null>,
    t: (text: string) => string,
): () => void {
    const showCharacter = () => {
        const character = old.currentCharacter();
        if (character === null) return;
        void show({ of: 'character', character }).then((rejected) => {
            if (rejected !== null) old.failed(t('Couldn’t load stats. Reload the page.'));
        });
    };
    buttons.character.addEventListener('click', showCharacter);
    return () => {
        buttons.character.removeEventListener('click', showCharacter);
    };
}
