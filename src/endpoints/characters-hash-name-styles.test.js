import assert from 'node:assert/strict';
import { test } from 'node:test';


const { serializeQueryHashesBinary } = await import('./characters.js');
const { deserializeQueryHashesBinary } = await import('../../public/scripts/query-hashes-binary.js');

const row = { id: 'Ilse.png', isGroup: false, version: 3, tagIdsHash: 7, date_added: 1, create_date: null, date_last_chat: 0, chat_size: 0, data_size: 0, chat: 'Ilse - 1' };
const nameStyles = { styles: { a1: { layers: { rest: [{ property: 'color', value: 'teal' }] }, picture: { before: false, after: false, crop: null, image: null }, note: 'the "heir" ✦', fonts: [] } }, things: { 41: 'a1' } };

/** @param {Buffer} buffer */
const read = buffer => deserializeQueryHashesBinary(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));

test('appends name styles to a list page\'s hashes only when asked', () => {
    const base = { seq: 5, token: 'l9', total: 1, approxTotal: false, hashRows: [row], hidden: 2, cursor: 'c', favHashRows: [row] };
    const withNameStyles = read(serializeQueryHashesBinary({ ...base, nameStyles }));
    assert.deepEqual(withNameStyles.nameStyles, nameStyles);
    assert.equal(withNameStyles.hashRows[0].id, 'Ilse.png');
    assert.equal(withNameStyles.favHashRows?.[0].chat, 'Ilse - 1');
    assert.equal(withNameStyles.hidden, 2);
    assert.equal(read(serializeQueryHashesBinary(base)).nameStyles, undefined);
});

test('includes folder rows beside hash rows in a folder list page', () => {
    const leadRows = [{ id: 'f1', name: 'Vault ✦', thing: '12', count: 3, countApprox: true }, { id: 'none' }];
    const base = { seq: 5, token: 'l9', total: 3, approxTotal: false, hashRows: [row], cursor: 'c' };
    const page = read(serializeQueryHashesBinary({ ...base, nameStyles, leadRows }));
    assert.deepEqual(page.leadRows, leadRows);
    assert.deepEqual(page.nameStyles, nameStyles);
    assert.equal(page.hashRows[0].id, 'Ilse.png');
    assert.deepEqual(read(serializeQueryHashesBinary(base)).leadRows, []);
});
