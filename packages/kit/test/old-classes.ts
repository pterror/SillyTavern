import fs from 'node:fs';
import path from 'node:path';
import {
    NAME_BOX_CLASS,
    NAME_PICTURE_CLASS,
    NAME_STYLE_SCOPE_CLASS,
    TRIGGER_MARK_CLASS,
    nameClass,
    namePictureClass,
} from '@st/protocol/name-styles';

// The guard on the kit drawing alone: no element the kit draws carries a class the old stylesheets select, so none of
// their rules reach it. The classes come from the stylesheets `public/index.html` links and those they `@import`.

const PUBLIC = path.resolve(import.meta.dirname, '../../../public');

// The name-style contract's own classes (@st/protocol/name-styles), which the name-style sheet made from the user's
// styles selects; the kit's `Name` carries them on purpose, though worldbuilding.css also selects some inside `.wb`.
const NAME_STYLE_CLASSES: ReadonlySet<string> = new Set([
    NAME_BOX_CLASS,
    NAME_PICTURE_CLASS,
    namePictureClass('before'),
    namePictureClass('after'),
    NAME_STYLE_SCOPE_CLASS,
    TRIGGER_MARK_CLASS,
    ...(['name', 'title', 'excerpt'] as const).flatMap((labelKind) =>
        nameClass({ thing: '', labelKind })
            .split(' ')
            .filter((each) => each !== 'name-style-'),
    ),
]);

// A class selector's name, CSS escapes included (`.sm\:flex`).
const CLASS = /\.(-?(?:[_a-zA-Z\u00a0-\uffff]|\\[^\n])(?:[-_a-zA-Z0-9\u00a0-\uffff]|\\[^\n])*)/g;
const IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g;

const unescape = (name: string): string =>
    name.replace(/\\([0-9a-fA-F]{1,6}) ?|\\(.)/g, (_, hex: string | undefined, char: string | undefined) =>
        hex === undefined ? char! : String.fromCodePoint(parseInt(hex, 16)),
    );

/** The classes each rule's selector in `file` and the files it imports names. */
function scan(file: string, into: Set<string>, seen: Set<string>): void {
    if (seen.has(file)) return;
    seen.add(file);
    // theme-defaults.css and user.css are written at run time; a missing one selects nothing.
    if (!fs.existsSync(file)) return;
    const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, url] of source.matchAll(IMPORT))
        scan(url!.startsWith('/') ? path.join(PUBLIC, url!) : path.resolve(path.dirname(file), url!), into, seen);
    // Strings hold no selectors (`[href$=".png"]`, `content: "."`).
    const css = source.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, '""');
    // A rule's prelude is what precedes its `{`; a declaration ends at `;`. Nested rules are preludes too. At-rules'
    // preludes (`@media (…)`) and keyframe selectors name no classes.
    let prelude = '';
    for (const char of css) {
        if (char === '{') {
            const text = prelude.trim();
            if (!text.startsWith('@')) for (const [, name] of text.matchAll(CLASS)) into.add(unescape(name!));
            prelude = '';
        } else if (char === '}' || char === ';') prelude = '';
        else prelude += char;
    }
}

let classes: ReadonlySet<string> | undefined;

/** Every class the old stylesheets select, but the name-style contract's. */
export function oldClasses(): ReadonlySet<string> {
    if (classes !== undefined) return classes;
    const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
    const found = new Set<string>();
    const seen = new Set<string>();
    for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
        if (!/\brel=["']?stylesheet\b/.test(tag)) continue;
        const href = /\bhref=["']([^"']+)["']/.exec(tag)?.[1];
        if (href !== undefined) scan(path.join(PUBLIC, href), found, seen);
    }
    for (const own of NAME_STYLE_CLASSES) found.delete(own);
    classes = found;
    return found;
}

/** Where an element is the kit's: under a `[data-kit]` root and not in a `[data-host]` subtree (old markup's). */
const isKits = (element: Element): boolean =>
    element.closest('[data-kit]') !== null && element.closest('[data-host]') === null;

/** `element`'s old classes, described, where the kit drew it; else null. */
export function oldClassesOn(element: Element): string | null {
    const old = oldClasses();
    const found = [...element.classList].filter((each) => old.has(each));
    if (found.length === 0 || !isKits(element)) return null;
    const kit = element.closest('[data-kit]')!.getAttribute('data-kit');
    return `<${element.localName} class="${element.className}"> in [data-kit=${kit}]: .${found.join(', .')}`;
}

/** Each element of `root`, itself included, that the kit drew with an old class, described. */
export function oldClassesIn(root: Element | Document): string[] {
    const elements = [...(root instanceof Element ? [root] : []), ...root.querySelectorAll('[class]')];
    return elements.flatMap((element) => oldClassesOn(element) ?? []);
}
