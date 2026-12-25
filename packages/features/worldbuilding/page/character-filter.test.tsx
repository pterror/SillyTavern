import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { CharacterFilterView } from '../protocol.ts';
import { CharacterFilterSentence } from './CharacterFilter.tsx';

const client: Client = {
    send: async () => ({ ok: true }),
    view: () => () => undefined,
    write: () => {},
    flush: async () => true,
    keptView: () => ({ now: () => undefined, before: () => undefined }),
    sessionMoved: async () => {},
    reread: async () => {},
    version: () => 0,
};

test("renders a filter's tag by its thing or its key", () => {
    const filter: CharacterFilterView = {
        exclude: false,
        characters: [],
        tags: [
            { key: 'a1', named: { thing: '42', text: 'Rogue', labelKind: 'name' } },
            { key: 'gone-key', named: null },
        ],
        more: 0,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <CharacterFilterSentence filter={filter} adding={false} onChange={() => {}} onAdding={() => {}} />
            </UiProvider>
        ),
        host,
    );
    const chips = [...host.querySelectorAll('.wb-filter-item .wb-key-trigger')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['Tag: Rogue', 'Tag: gone-key']);
    const name = chips[0]?.querySelector('.named');
    expect(name?.getAttribute('data-thing')).toBe('42');
    expect(name?.classList.contains('name-style-42')).toBe(true);
    expect(chips[1]?.querySelector('.named')).toBeNull();
    dispose();
    host.remove();
});
