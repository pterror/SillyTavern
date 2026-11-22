import { describe, test, expect } from '@jest/globals';
import { focusCounterpart, splitSelectorList } from '../public/scripts/focus-selector.js';

describe('focusCounterpart', () => {
    test('maps a plain hover to focus-visible', () => {
        expect(focusCounterpart('.menu_button:hover')).toBe('.menu_button:focus-visible');
    });

    test('keeps the other parts of a compound selector', () => {
        expect(focusCounterpart('button.menu_button[data-x="a:hover"]:hover:not(.disabled)'))
            .toBe('button.menu_button[data-x="a:hover"]:focus-visible:not(.disabled)');
    });

    test('maps a hovered ancestor to a focused one', () => {
        expect(focusCounterpart('.mes:hover .mes_buttons')).toBe('.mes:focus-visible .mes_buttons');
    });

    test('returns null for a hover that is only negated', () => {
        expect(focusCounterpart('.mes:not(:hover) .lore-mark')).toBeNull();
        expect(focusCounterpart(':not(.a:hover)')).toBeNull();
    });

    test('maps hovers inside and beside :not', () => {
        expect(focusCounterpart('&:hover:not(:has(.argument-name:hover, .argument-types:hover))'))
            .toBe('&:focus-visible:not(:has(.argument-name:focus-visible, .argument-types:focus-visible))');
    });

    test('maps a hover inside :has', () => {
        expect(focusCounterpart('#tagList .tag:has(.tag_remove:hover) .tag_name'))
            .toBe('#tagList .tag:has(.tag_remove:focus-visible) .tag_name');
    });

    test('treats a double negation as a hover', () => {
        expect(focusCounterpart('.a:not(:not(:hover))')).toBe('.a:not(:not(:focus-visible))');
    });

    test('returns null for a hover inside an unknown pseudo-class', () => {
        expect(focusCounterpart('li:nth-child(2 of .x:hover)')).toBeNull();
    });

    test('ignores names that only start with hover', () => {
        expect(focusCounterpart('.a:hover-ish')).toBeNull();
    });

    test('returns null without a hover', () => {
        expect(focusCounterpart('.a .b')).toBeNull();
    });
});

describe('splitSelectorList', () => {
    test('splits at top-level commas only', () => {
        expect(splitSelectorList('.a:hover, :is(.b, .c):hover, [data-x="1,2"]:hover'))
            .toEqual(['.a:hover', ':is(.b, .c):hover', '[data-x="1,2"]:hover']);
    });

    test('translates each selector of a list separately', () => {
        expect(splitSelectorList('.a:hover, .b, .c:not(:hover)').map(focusCounterpart))
            .toEqual(['.a:focus-visible', null, null]);
    });
});
