import { flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test } from 'vite-plus/test';
import { Avatar, Button } from '@st/kit';
import { toElement, viewOf } from '@st/kit/host';
import { createCommands } from '@st/page/commands';
import { oldClassesIn } from '@st/kit/old-classes';
import { text, textString } from '@st/protocol/text';
import { KitRoot, kitOf } from '../src/kit-root.tsx';

// The kit's drawing surfaces under the context the composition root gives them draw no old markup.

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

test('an Avatar and a Button under the root’s kit draw no old classes', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const kit = kitOf(createCommands(), (key) => (typeof key === 'string' ? key : textString(key)), 'en');
    const of = {
        images: [
            { url: '/a.webp', still: null },
            { url: '/b.webp', still: null },
        ],
        collage: true,
    };
    const dispose = render(
        () => (
            <KitRoot kit={kit}>
                {toElement(viewOf(Avatar, { label: text`Rogue`, of, animated: false }))}
                {toElement(viewOf(Button, { label: text`Add`, icon: 'add', onPress: () => undefined }))}
            </KitRoot>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    flush();
    expect(host.querySelectorAll('[data-kit=avatar] img')).toHaveLength(2);
    expect(oldClassesIn(host)).toEqual([]);
});
