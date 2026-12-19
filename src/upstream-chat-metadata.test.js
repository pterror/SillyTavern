import { expect, test } from 'bun:test';
import { backgroundOfCss, fromUpstreamMetadata } from './upstream-chat-metadata.js';
import { singles } from './settings-cascade.js';

test('reads background name from a stored CSS url', () => {
    expect(backgroundOfCss('url("backgrounds/a%20b.png")')).toBe('a b.png');
    expect(backgroundOfCss('url(\'user/images/C/x%20y.png\')')).toBe('user/images/C/x y.png');
    expect(backgroundOfCss('url("backgrounds/100%.png")')).toBe('100%.png');
    expect(backgroundOfCss(null)).toBeNull();
    expect(backgroundOfCss('none')).toBeNull();
    expect(backgroundOfCss('')).toBeNull();
});

test('imports locked background as chat background statement', () => {
    expect(fromUpstreamMetadata({ custom_background: 'url("backgrounds/tavern.png")', note_prompt: 'x' })).toEqual({ metadata: { note_prompt: 'x' }, statements: singles({ 'background/name': 'tavern.png' }) });
    expect(fromUpstreamMetadata({ custom_background: '', note_prompt: 'x' })).toEqual({ metadata: { note_prompt: 'x' }, statements: [] });
    expect(fromUpstreamMetadata({ note_prompt: 'x' })).toEqual({ metadata: { note_prompt: 'x' }, statements: [] });
});

test('imports locked persona as chat persona statement', () => {
    expect(fromUpstreamMetadata({ persona: 'ann.png', note_prompt: 'x' })).toEqual({ metadata: { note_prompt: 'x' }, statements: singles({ persona: 'ann.png' }) });
    expect(fromUpstreamMetadata({ persona: '', note_prompt: 'x' })).toEqual({ metadata: { note_prompt: 'x' }, statements: [] });
});
