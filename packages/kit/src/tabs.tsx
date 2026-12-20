import { createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Tabs as InteractTabs } from '@pterror/interact-solid/2/tabs';
import { Deck } from './deck.tsx';
import { useTextString } from './text.tsx';
import type { TabsProps } from './api.ts';

/** Peer views in one place (interact's tabs, automatic activation), each kept drawn once shown, as a `Deck` keeps it. */
export function Tabs(props: TabsProps): JSX.Element {
    const string = useTextString();
    const ids = createMemo(() => props.tabs.map((tab) => tab.id));
    const labels = createMemo(() => Object.fromEntries(props.tabs.map((tab) => [tab.id, string(tab.label)])));
    return (
        <div data-kit="tabs">
            <InteractTabs
                {...{
                    get items() {
                        return ids();
                    },
                    get itemLabels() {
                        return labels();
                    },
                    get value() {
                        return props.selected;
                    },
                    get label() {
                        return string(props.label);
                    },
                    onValueChange: (next: string | number | null) => {
                        if (next !== null && String(next) !== props.selected) props.onSelect(String(next));
                    },
                }}
            >
                <Deck
                    {...{
                        get shown() {
                            return props.selected;
                        },
                        get views() {
                            return ids();
                        },
                        view: (id: string) => props.panel(id),
                    }}
                />
            </InteractTabs>
        </div>
    );
}
