import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { data } from '@st/protocol/test-data';
import type { Avatar as Images } from '@st/protocol';
import { Avatar, Button, Name, NameSample, Stack } from '../src/index.ts';
import { ICON_NAMES, iconClass } from '../src/icons.tsx';
import { toElement } from '../src/host.ts';
import { mount, view } from './mount.tsx';
import { oldClasses, oldClassesIn } from './old-classes.ts';

// The drawing surfaces' own check; every other kit test is checked by packages/ui/test/kit-classes.ts.

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function drawn(draw: () => ReturnType<typeof toElement>) {
    const m = mount(draw);
    cleanups.push(m.dispose);
    return m.host;
}

const image = (url: string) => ({ url, still: `${url}.still` });
const AVATARS: Record<string, Images> = {
    'one image': { images: [image('/a')], collage: false },
    'a collage of two': { images: [image('/a'), image('/b')], collage: true },
    'a collage of three': { images: [image('/a'), image('/b'), image('/c')], collage: true },
    'a collage of four': { images: ['/a', '/b', '/c', '/d'].map(image), collage: true },
    'no image': { images: [], collage: true },
};

test('the old stylesheets are read: they select the old list’s avatar and Font Awesome’s classes', () => {
    for (const each of ['avatar', 'avatar_collage', 'img_1', 'missing-avatar', 'fa-solid', 'ch_name'])
        expect(oldClasses().has(each)).toBe(true);
});

test.each(Object.entries(AVATARS))('an Avatar of %s draws no old class', (_, of) => {
    const host = drawn(() => toElement(view(Avatar, { label: text`Rogue`, of, animated: false })));
    expect(host.querySelector('[data-kit=avatar]')).not.toBeNull();
    expect(oldClassesIn(host)).toEqual([]);
});

test('every icon draws no old class, and its character is Font Awesome’s for it', () => {
    const fontAwesome = fs.readFileSync(
        path.resolve(import.meta.dirname, '../../../public/css/fontawesome.min.css'),
        'utf8',
    );
    const host = drawn(() =>
        toElement(
            view(Stack, {
                children: ICON_NAMES.map((icon) =>
                    view(Button, { label: text`${data(icon)}`, icon, iconOnly: true, onPress: () => undefined }),
                ),
            }),
        ),
    );
    expect(oldClassesIn(host)).toEqual([]);
    for (const icon of ICON_NAMES) {
        const drawnIcon = host.querySelector<HTMLElement>(`[data-part=icon][data-icon=${icon}]`)!;
        const glyph = drawnIcon.style.getPropertyValue('--kit-glyph').slice(1, -1).codePointAt(0)!.toString(16);
        const rule = new RegExp(`\\.${iconClass(icon)}:before(?:,[^{]*)?\\{content:"\\\\([0-9a-f]+)"`).exec(
            fontAwesome,
        );
        expect([icon, glyph]).toEqual([icon, rule?.[1]]);
    }
});

test('a Name and a NameSample carry only the name-style contract’s classes of the old ones', () => {
    const host = drawn(() =>
        toElement(
            view(Stack, {
                children: [
                    view(Name, { name: data('Rogue'), thing: '7' }),
                    view(NameSample, { name: data('Rogue'), thing: '7', declarations: [] }),
                ],
            }),
        ),
    );
    expect(oldClassesIn(host)).toEqual([]);
});
