import { expect, test } from 'bun:test';
import { backgroundOfCss, cssOfBackground } from './upstream-chat-metadata.js';

test('reads background name from a stored CSS url', () => {
    expect(backgroundOfCss('url("backgrounds/a%20b.png")')).toBe('a b.png');
    expect(backgroundOfCss('url(\'user/images/C/x%20y.png\')')).toBe('user/images/C/x y.png');
    expect(backgroundOfCss('url("backgrounds/100%.png")')).toBe('100%.png');
    expect(backgroundOfCss(null)).toBeNull();
    expect(backgroundOfCss('none')).toBeNull();
    expect(backgroundOfCss('')).toBeNull();
});

test('writes the css url it reads', () => {
    for (const name of ['a b.png', 'user/images/C/x y.png']) expect(backgroundOfCss(cssOfBackground(name))).toBe(name);
});
