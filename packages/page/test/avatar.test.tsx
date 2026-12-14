import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Avatar } from '@st/protocol';
import { AvatarImage } from '../src/avatar.tsx';

const animatedIvy: Avatar = { images: [{ url: '/thumbnail/a-ivy', still: '/thumbnail/s-ivy' }], collage: false };

test('draws a still in place of an animated thumbnail while animated thumbnails are off', () => {
    const host = document.createElement('div');
    const [animated, setAnimated] = createSignal(true);
    const dispose = render(
        () => <AvatarImage avatar={animatedIvy} animated={animated()} title="Ivy" class="extra" />,
        host,
    );
    const box = host.firstElementChild as HTMLElement;
    expect(box.className).toBe('avatar extra');
    expect(box.querySelector('img')?.getAttribute('src')).toBe('/thumbnail/a-ivy');
    setAnimated(false);
    flush();
    expect(box.querySelector('img')?.getAttribute('src')).toBe('/thumbnail/s-ivy');
    dispose();
});

test("draws a group's collage, and an icon for a group with no image", () => {
    const host = document.createElement('div');
    const collage: Avatar = {
        images: [
            { url: '/a.webp', still: null },
            { url: '/b.webp', still: null },
        ],
        collage: true,
    };
    const [avatar, setAvatar] = createSignal(collage);
    const dispose = render(() => <AvatarImage avatar={avatar()} animated={false} title="Crew" />, host);
    const box = host.firstElementChild as HTMLElement;
    expect(box.className).toBe('avatar avatar_collage collage_2');
    expect([...box.querySelectorAll('img')].map((img) => [img.className, img.getAttribute('src')])).toEqual([
        ['img_1', '/a.webp'],
        ['img_2', '/b.webp'],
    ]);
    setAvatar({ images: [], collage: true });
    flush();
    expect(host.firstElementChild?.className).toBe('missing-avatar fa-solid fa-user-slash');
    dispose();
});
