import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vite-plus/test';

const PUBLIC = path.resolve(import.meta.dirname, '../../../public');

const stylesheets = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const at = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'lib' ? [] : stylesheets(at);
        return entry.name.endsWith('.css') ? [at] : [];
    });

test('worldbuilding draws with the theme tokens, with no custom properties of its own', () => {
    const own = stylesheets(PUBLIC).flatMap((file) =>
        [...fs.readFileSync(file, 'utf8').matchAll(/--wb-[\w-]+/g)].map(
            (found) => `${path.relative(PUBLIC, file)}: ${found[0]}`,
        ),
    );
    expect(own).toEqual([]);
});
