import { describe, test, expect, beforeEach } from '@jest/globals';
import {
    openRightMenu,
    closeRightMenu,
    isRightMenuOpen,
    getOpenRightMenus,
    resetRightMenuState,
} from '../public/scripts/right-menu-state.js';

beforeEach(() => {
    resetRightMenuState();
});

describe('openRightMenu / isRightMenuOpen', () => {

    test('is idempotent', () => {
        openRightMenu('rm_ch_create_block');
        openRightMenu('rm_ch_create_block');
        expect(getOpenRightMenus()).toEqual(['rm_ch_create_block']);
    });

    test('accepts a leading "#" the same as a bare id', () => {
        openRightMenu('#rm_ch_create_block');
        expect(isRightMenuOpen('rm_ch_create_block')).toBe(true);
        expect(isRightMenuOpen('#rm_ch_create_block')).toBe(true);
    });
});

describe('several open menus', () => {
    test('keeps another menu open when opening one', () => {
        openRightMenu('rm_ch_create_block');
        openRightMenu('rm_characters_block');
        expect(isRightMenuOpen('rm_ch_create_block')).toBe(true);
        expect(isRightMenuOpen('rm_characters_block')).toBe(true);
    });

});

describe('closeRightMenu', () => {

    test('leaves other open menus open', () => {
        openRightMenu('rm_ch_create_block');
        openRightMenu('rm_characters_block');
        closeRightMenu('rm_ch_create_block');
        expect(isRightMenuOpen('rm_ch_create_block')).toBe(false);
        expect(isRightMenuOpen('rm_characters_block')).toBe(true);
    });

    test('ignores a menu that was never open', () => {
        expect(() => closeRightMenu('rm_ch_create_block')).not.toThrow();
        expect(isRightMenuOpen('rm_ch_create_block')).toBe(false);
    });
});

describe('resetRightMenuState', () => {
    test('clears everything', () => {
        openRightMenu('rm_ch_create_block');
        openRightMenu('rm_characters_block');
        resetRightMenuState();
        expect(getOpenRightMenus()).toEqual([]);
    });
});
