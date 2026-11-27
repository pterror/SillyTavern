import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import { jsFiles } from '../scripts/public-exports.mjs';

const root = path.resolve(process.cwd(), '..');
const eventsSource = fs.readFileSync(path.join(root, 'public/scripts/events.js'), 'utf8');
const declaration = eventsSource.slice(eventsSource.indexOf('export const event_types = {'), eventsSource.indexOf('};', eventsSource.indexOf('export const event_types = {')));
const declared = new Set([...declaration.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)].map(match => match[1]));

const appFiles = [...jsFiles(path.join(root, 'public')), path.join(root, 'public/script.js')];
const testFiles = jsFiles(path.join(root, 'tests'));
const REFERENCE = /\b(?:event_types|eventTypes)\.([A-Z][A-Z0-9_]*)\b/g;

describe('event types', () => {
    test('declares every event type the app or tests name', () => {
        const undeclared = [];
        for (const file of [...new Set(appFiles), ...testFiles]) {
            for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(REFERENCE)) {
                if (!declared.has(name)) undeclared.push(`${path.relative(root, file)}: ${name}`);
            }
        }
        expect(undeclared).toEqual([]);
    });

});
