import { expect, test } from 'vitest';
import { attachable } from './file-text.ts';

const textOf = async (body: BlobPart, type: string) => (await attachable(new File([body], 'a', { type }))).text();

test('a text file is attached as it is', async () => {
    expect(await textOf('one\r\n\ttwo  ü\n', 'text/x-python')).toBe('one\r\n\ttwo  ü\n');
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...'hé'].flatMap((each) => [each.charCodeAt(0), 0])]);
    expect(await textOf(utf16, 'text/plain')).toBe('hé');
});

test('a page is attached as its words, without its code', async () => {
    const page =
        '<html><head><title>T</title></head><body><style>p{}</style><p> One </p>\n\n<script>two()</script><p>Three</p>';
    expect(await textOf(page, 'text/html')).toBe('One\nThree');
});

test('a picture is attached as it is, and what is neither media nor text is refused', async () => {
    const picture = new File([new Uint8Array([0, 1])], 'a.png', { type: 'image/png' });
    expect(await attachable(picture)).toBe(picture);
    await expect(textOf(new Uint8Array([80, 75, 0, 1]), 'application/zip')).rejects.toBeDefined();
    await expect(textOf(' \n', 'text/plain')).rejects.toBeDefined();
});
