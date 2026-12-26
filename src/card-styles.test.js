import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { stylesOfNotes } from './card-styles.js';

const open = { mediaAllowed: true };
const closed = { mediaAllowed: false };

test('takes the styles out of the notes, with the card\'s classes named as its texts have them', () => {
    const css = stylesOfNotes('A **note**.\n\n<style>\nbody { color: red; }\n.box.custom-a, #x .b-c:hover { top: 1.5px; }\n</style>\nMore. <STYLE type="text/css">i { left: 0 }</STYLE>', closed);
    assert.match(css, /body {\n {2}color: red;/);
    assert.match(css, /\.custom-box\.custom-a,\n#x \.custom-b-c:hover {\n {2}top: 1\.5px;/);
    assert.match(css, /i {\n {2}left: 0;/);
    assert.equal(stylesOfNotes('No styles.', open), '');
});

test('loads from other sites only where the user allows it, and never their sheets', () => {
    const notes = '<style>@import "https://elsewhere.example/b.css";\n@media (min-width: 1px) { .box { background: url(https://elsewhere.example/a.png); color: red; } }\nb { background: url("//elsewhere.example/c.png") }</style>';
    assert.match(stylesOfNotes(notes, open), /a\.png[\s\S]*c\.png/);
    assert.doesNotMatch(stylesOfNotes(notes, open), /b\.css/);
    assert.doesNotMatch(stylesOfNotes(notes, closed), /elsewhere/);
    assert.match(stylesOfNotes(notes, closed), /color: red/);
});

test('leaves out styles shown as code, and what isn\'t CSS', () => {
    assert.equal(stylesOfNotes('Write `<style>a { top: 0 }</style>` or\n```html\n<style>b { top: 0 }</style>\n```\n', open), '');
    assert.match(stylesOfNotes('```\n<style>b { top: 0 }</style>\n```\n<style>c { top: 0 }</style>', open), /^c {/);
    assert.equal(stylesOfNotes('<style>a { { }</style>', open), '');
});
