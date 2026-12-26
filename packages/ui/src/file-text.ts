import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { text } from '@st/protocol/text';

// Files as they are attached: a picture, video or sound as it is, any other as the text in it.

const MOST_MEGABYTES = 350;

// Vendored under public/lib, and big, so they are loaded only for a file that needs them.
const lib = (name: string): Promise<unknown> => import(/* @vite-ignore */ `/lib/${name}`);

type PdfPage = { getTextContent(): Promise<{ items: { str?: string }[] }> };
type Pdf = { numPages: number; getPage(number: number): Promise<PdfPage> };
type Book = {
    ready: Promise<unknown>;
    spine: { each(visit: (section: { href: string }) => void): void };
    load(href: string): Promise<unknown>;
};
type Readers = {
    pdfjsLib?: { getDocument(data: ArrayBuffer): { promise: Promise<Pdf> } };
    ePub?: (book: ArrayBuffer) => Book;
};
const readers = globalThis as Readers;

const plain = (written: string): string => written.replaceAll('\r', '').replaceAll(/[\t\u00A0]/g, ' ');
const squeezed = (written: string): string => written.replaceAll(/ {2,}/g, ' ').trim();

/** Without its layout: no empty lines, nothing before or after the words of one. */
const inLines = (written: string): string =>
    squeezed(
        plain(written)
            .split('\n')
            .map((each) => each.trim())
            .filter((each) => each !== '')
            .join('\n'),
    );

/** With its paragraphs and the indents of its lines, but no long gaps. */
const inParagraphs = (written: string): string =>
    squeezed(
        plain(written)
            .replaceAll(/\n{4,}/g, '\n\n\n\n')
            .replaceAll(/^ +$/gm, ''),
    );

async function pdfText(file: File): Promise<string> {
    if (readers.pdfjsLib === undefined) {
        await lib('pdf.min.mjs');
        await lib('pdf.worker.min.mjs');
    }
    const pdf = await readers.pdfjsLib!.getDocument(await file.arrayBuffer()).promise;
    const pages: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, as a page takes memory
        const { items } = await (await pdf.getPage(number)).getTextContent();
        pages.push(items.map(({ str = '' }) => str).join(' '));
    }
    return inLines(pages.join('\n'));
}

async function epubText(file: File): Promise<string> {
    if (readers.ePub === undefined) {
        await lib('jszip.min.js');
        await lib('epub.min.js');
    }
    const book = readers.ePub!(await file.arrayBuffer());
    await book.ready;
    const parts: string[] = [];
    book.spine.each(({ href }) => parts.push(href));
    const chapters = await Promise.all(parts.map((href) => book.load(href)));
    return inParagraphs(
        chapters
            .map((chapter) =>
                chapter instanceof Document ? (chapter.querySelector('body')?.textContent.trim() ?? '') : '',
            )
            .filter((chapter) => chapter !== '')
            .join('\n'),
    );
}

async function pageText(file: File): Promise<string> {
    // A document made this way runs no scripts and loads nothing.
    const page = new DOMParser().parseFromString(await writtenIn(file), 'text/html');
    for (const each of page.querySelectorAll('script, style, noscript, template')) each.remove();
    const article = isProbablyReaderable(page) ? new Readability(page).parse()?.textContent : null;
    return article == null ? inLines(page.body.textContent) : inParagraphs(article);
}

const encodingOf = ([first, second]: Uint8Array): string =>
    first === 0xff && second === 0xfe ? 'utf-16le' : first === 0xfe && second === 0xff ? 'utf-16be' : 'utf-8';

/** The text of a text file; rejects with a Text for any other. */
async function writtenIn(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const written = new TextDecoder(encodingOf(bytes)).decode(bytes);
    if (written.includes('\0')) throw text`Binary files are not supported. Select a text file or image.`;
    return written;
}

const EXTRACTED: Readonly<Record<string, (file: File) => Promise<string>>> = {
    'application/pdf': pdfText,
    'application/epub+zip': epubText,
    'text/html': pageText,
    'text/markdown': async (file) => inParagraphs(await writtenIn(file)),
};

/** What to attach for a file. Rejects with a Text if it can't be. */
export async function attachable(file: File): Promise<File> {
    if (/^(image|video|audio)\//.test(file.type)) return file;
    if (file.size > MOST_MEGABYTES * 1024 * 1024) throw text`File is too big. Maximum size is ${MOST_MEGABYTES} MB.`;
    const written = await (EXTRACTED[file.type] ?? writtenIn)(file);
    if (written.trim() === '') throw text`There is no text in this file.`;
    return new File([written], file.name, { type: 'text/plain' });
}
