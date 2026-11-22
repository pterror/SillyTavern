import { describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';

/** @type {object[]} */
const saved = [];
mock.module('./endpoints/images.js', {
    namedExports: {
        saveUserImageFile: async (/** @type {any} */ directories, /** @type {any} */ lib, /** @type {any} */ image) => {
            saved.push({ directories, lib, image });
            return { path: `user/images/${image.subFolder}/${image.filename}.${image.format}`, metadata: null };
        },
    },
});

const { imagesInCompletion, noteReplyImages, storeReplyImages } = await import('./reply-images.js');

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';

describe('reply images', () => {
    test('returns the images of a non-streamed response by source', () => {
        const gemini = { responseContent: { parts: [{ text: 'hi' }, { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }, { thought: true, inlineData: { mimeType: 'image/png', data: 'x' } }] } };
        assert.deepEqual(imagesInCompletion(gemini, { mainApi: 'openai', source: 'makersuite' }), [PNG]);
        const openrouter = { choices: [{ message: { images: [{ type: 'image_url', image_url: { url: JPEG } }, { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] } }] };
        assert.deepEqual(imagesInCompletion(openrouter, { mainApi: 'openai', source: 'openrouter' }), [JPEG]);
        assert.deepEqual(imagesInCompletion(openrouter, { mainApi: 'openai', source: 'custom' }), []);
        assert.deepEqual(imagesInCompletion(openrouter, { mainApi: 'textgenerationwebui', source: 'openrouter' }), []);
    });

    test('adds streamed images to the pending reply', () => {
        const pending = {};
        noteReplyImages(pending, { choices: [{ delta: { content: 'a' } }] });
        assert.equal(/** @type {any} */ (pending).replyImages, undefined);
        noteReplyImages(pending, { choices: [{ delta: { images: [{ type: 'image_url', image_url: { url: JPEG } }] } }] });
        noteReplyImages(pending, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }] } }] });
        assert.deepEqual(/** @type {any} */ (pending).replyImages, [JPEG, PNG]);
    });

    test('writes images once each to the speaker folder as reply media', async () => {
        saved.length = 0;
        const pending = {
            directories: { userImages: '/x' }, chat: { store: { lib: 'lib' } }, name2: 'Cara',
            replyImages: [PNG, PNG], completion: {}, finish: { mainApi: 'openai', source: 'openrouter' },
        };
        /** @type {Record<string, any>} */
        const extra = { reasoning: '' };
        await storeReplyImages(pending, extra);
        assert.equal(saved.length, 1);
        assert.equal(/** @type {any} */ (saved[0]).image.subFolder, 'Cara');
        assert.equal(/** @type {any} */ (saved[0]).image.format, 'png');
        assert.deepEqual(extra.media.map((/** @type {any} */ m) => m.type), ['image']);
        assert.equal(extra.inline_image, true);
    });

    test('keeps the images of a continued reply', async () => {
        saved.length = 0;
        const pending = {
            directories: { userImages: '/x' }, chat: { store: { lib: 'lib' } }, name2: 'Cara', isContinue: true,
            anchorContent: { extra: { media: [{ url: 'user/images/Cara/old.png', type: 'image', source: 'api' }] } },
            replyImages: [JPEG], completion: {}, finish: { mainApi: 'openai', source: 'openrouter' },
        };
        /** @type {Record<string, any>} */
        const extra = {};
        await storeReplyImages(pending, extra);
        assert.deepEqual(extra.media.map((/** @type {any} */ m) => m.url), ['user/images/Cara/old.png', `user/images/Cara/${/** @type {any} */ (saved[0]).image.filename}.jpeg`]);
    });

    test('leaves a reply without images unchanged', async () => {
        saved.length = 0;
        /** @type {Record<string, any>} */
        const extra = { reasoning: '' };
        await storeReplyImages({ directories: {}, chat: { store: {} }, completion: { data: {} }, finish: { mainApi: 'openai', source: 'openrouter' } }, extra);
        assert.equal(saved.length, 0);
        assert.deepEqual(extra, { reasoning: '' });
    });
});
