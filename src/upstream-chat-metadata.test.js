import { expect, test } from 'bun:test';
import { BACKGROUND_STATEMENT_KEY, PERSONA_STATEMENT_KEY, backgroundOfCss, fromUpstreamMetadata } from './upstream-chat-metadata.js';

test('reads the background a stored CSS url names', () => {
    expect(backgroundOfCss('url("backgrounds/a%20b.png")')).toBe('a b.png');
    expect(backgroundOfCss('url(\'user/images/C/x%20y.png\')')).toBe('user/images/C/x y.png');
    expect(backgroundOfCss('url("backgrounds/100%.png")')).toBe('100%.png');
    expect(backgroundOfCss(null)).toBeNull();
    expect(backgroundOfCss('none')).toBeNull();
    expect(backgroundOfCss('')).toBeNull();
});

test('makes upstream\'s locked background the chat\'s statement of the background', () => {
    expect(fromUpstreamMetadata({ custom_background: 'url("backgrounds/tavern.png")', note_prompt: 'x' })).toEqual({ [BACKGROUND_STATEMENT_KEY]: 'tavern.png', note_prompt: 'x' });
    expect(fromUpstreamMetadata({ custom_background: '', note_prompt: 'x' })).toEqual({ note_prompt: 'x' });
    expect(fromUpstreamMetadata({ note_prompt: 'x' })).toEqual({ note_prompt: 'x' });
});

test('makes upstream\'s locked persona the chat\'s statement of the persona in use', () => {
    expect(fromUpstreamMetadata({ persona: 'ann.png', note_prompt: 'x' })).toEqual({ [PERSONA_STATEMENT_KEY]: 'ann.png', note_prompt: 'x' });
    expect(fromUpstreamMetadata({ persona: '', note_prompt: 'x' })).toEqual({ note_prompt: 'x' });
});
