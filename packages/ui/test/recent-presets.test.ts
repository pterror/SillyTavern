import { expect, test } from 'vite-plus/test';
import { recentStore } from '../src/recent-presets.ts';

test('remembers recent presets in storage, and nothing without it', () => {
    const store = recentStore(window.localStorage);
    window.localStorage.removeItem('presets/recent');
    store.use('a');
    store.use('b');
    expect(recentStore(window.localStorage).read()).toEqual(['b', 'a']);
    window.localStorage.setItem('presets/recent', 'not json');
    expect(store.read()).toEqual([]);
    expect(recentStore(null).use('a')).toEqual(['a']);
    expect(recentStore(null).read()).toEqual([]);
});
