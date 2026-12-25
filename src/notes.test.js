import { expect, test } from 'bun:test';

import { noteRefusal, notesInPrompt, notesOfUpstream, upstreamOfNotes } from './notes.js';

const chat = (/** @type {number} */ written) => Array.from({ length: written * 2 }, (_, i) => ({ is_user: i % 2 === 0 }));
const sent = (/** @type {any} */ notes, { defaults = {}, written = 1, avatar = /** @type {string | null} */ (null) } = {}) => notesInPrompt(notes, { defaults, chat: chat(written), avatar });

test('the author\'s note has the default note\'s fields where it says nothing', () => {
    const defaults = { default: 'Rain.', defaultDepth: 2, defaultPosition: 0, defaultRole: 1, allowWIScan: true };
    expect(sent({}, { defaults }).authorsNote).toEqual({ value: 'Rain.', position: 0, depth: 2, role: 1, scan: true });
    expect(sent({ author: { text: 'Snow.', depth: 0 } }, { defaults }).authorsNote).toEqual({ value: 'Snow.', position: 0, depth: 0, role: 1, scan: true });
    expect(sent({}).authorsNote).toEqual({ value: '', position: 1, depth: 4, role: 0, scan: false });
});

test('a note is sent each time as many user messages are written as it says', () => {
    const both = (/** @type {number} */ every, /** @type {number} */ written) => {
        const { authorsNote, injections } = sent({ author: { text: 'A', every }, mood: { text: 'B', every } }, { written });
        return [authorsNote !== null, 'note:mood' in injections];
    };
    expect(both(1, 0)).toEqual([true, true]);
    expect(both(3, 0)).toEqual([false, false]);
    expect(both(3, 2)).toEqual([false, false]);
    expect(both(3, 6)).toEqual([true, true]);
    expect(both(0, 1)).toEqual([false, false]);
});

test('notes that are off or decided by a script aren\'t sent', () => {
    const notes = { author: { text: 'A', off: true }, a: { text: 'B', off: true }, b: { text: 'C', filter: '{: :}' }, c: { text: '' } };
    expect(sent(notes)).toEqual({ authorsNote: null, injections: {}, scanned: [] });
});

test('lorebook keys look in the notes sent that say so', () => {
    const notes = { author: { text: 'A', scan: true }, a: { text: 'B', scan: true }, b: { text: 'C' }, d: { text: 'D', scan: true, every: 5 } };
    expect(sent(notes).scanned).toEqual(['A', 'B']);
});

test('a character\'s own note goes before, after or in place of the author\'s note', () => {
    const own = (/** @type {number} */ position, useChara = true) => sent({ author: { text: 'A' } }, { avatar: 'a.png', defaults: { chara: [{ name: 'a.png', prompt: 'Own', useChara, position }] } }).authorsNote?.value;
    expect([own(1), own(2), own(0), own(0, false)]).toEqual(['Own\nA', 'A\nOwn', 'Own', 'A']);
});

test('upstream\'s notes become ours and go back', () => {
    const upstream = {
        note_prompt: 'It rains.', note_interval: 2, note_depth: 3, note_position: 1, note_role: 0,
        script_injects: {
            mood: { value: 'Calm.', position: 1, depth: 2, scan: true, role: 1, filter: null },
            asked: { value: 'Only then.', position: 0, depth: 4, scan: false, role: 0, filter: '{: /return true :}' },
        },
    };
    const { metadata, notes } = notesOfUpstream({ ...upstream, other: 1 });
    expect(metadata).toEqual({ other: 1 });
    expect(notes).toEqual({
        author: { text: 'It rains.', every: 2, depth: 3, position: 'chat', role: 'system' },
        mood: { text: 'Calm.', position: 'chat', depth: 2, role: 'user', scan: true },
        asked: { text: 'Only then.', position: 'after', depth: 4, role: 'system', scan: false, filter: '{: /return true :}' },
    });
    expect(upstreamOfNotes(notes)).toEqual(upstream);
    expect(notesOfUpstream({ other: 1 })).toEqual({ metadata: { other: 1 }, notes: {} });
    expect(upstreamOfNotes({})).toEqual({});
});

test('what isn\'t a note is refused', () => {
    expect(noteRefusal({ text: 'A', position: 'chat', depth: 0, role: 'user', scan: true, every: 1, off: false })).toBe(null);
    for (const wrong of [null, [], 'A', { text: 1 }, { position: 'constructor' }, { depth: -1 }, { every: 1.5 }, { role: 'none' }, { scan: 1 }]) expect(noteRefusal(wrong)).toBeString();
});
