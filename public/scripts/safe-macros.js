export const TRIM_MACRO = /(?:\r?\n)*{{trim}}(?:\r?\n)*/gi;

const SAFE_MACRO_NAMES = new Set([
    'char', 'user', 'group', 'groupnotmuted', 'notchar', 'charifnotgroup',
    'description', 'chardescription', 'personality', 'charpersonality', 'scenario', 'charscenario',
    'persona', 'mesexamples', 'mesexamplesraw', 'charprompt', 'charinstruction', 'chardepthprompt',
    'charfirstmessage', 'charversion', 'char_version', 'charcreatornotes', 'creatornotes', 'systemprompt',
    'model', 'maxcontext', 'maxcontexttokens', 'maxprompt', 'maxprompttokens', 'maxresponse', 'maxresponsetokens',
    'newline', 'space', 'noop', 'trim', '//', 'original', 'input', 'ismobile',
    'lastmessage', 'lastmessageid', 'lastusermessage', 'lastcharmessage', 'firstincludedmessageid',
    'firstdisplayedmessageid', 'lastswipeid', 'currentswipeid', 'lastgenerationtype', 'allchatrange',
    'date', 'time', 'weekday', 'isodate', 'isotime', 'datetimeformat', 'idleduration', 'idle_duration', 'timediff',
    'getvar', 'getglobalvar', 'hasvar', 'hasglobalvar', 'getvarkey', 'getglobalvarkey', 'hasextension',
    'reverse', 'outlet',
]);

/**
 * @param {string} name
 * @returns {boolean}
 */
function isSafeMacroName(name) {
    const lower = name.toLowerCase();
    return SAFE_MACRO_NAMES.has(lower) || /^time_utc[-+]\d+$/.test(lower);
}

/**
 * @param {string} inner
 * @returns {string | null}
 */
function macroName(inner) {
    const body = inner.trimStart();
    if (body.startsWith('//')) return '//';
    if (/^[.$]/.test(body)) return null;
    const match = /^[#/!?~>]*\s*([^\s:{}|]+)/.exec(body);
    return match ? match[1] : null;
}

/**
 * @param {string} text
 * @returns {{ start: number, end: number }[]} where each macro not inside another starts and ends in the text
 */
export function topLevelMacroSpans(text) {
    /** @type {{ start: number, end: number }[]} */
    const spans = [];
    let depth = 0;
    let start = -1;
    for (let i = 0; i < text.length - 1; i++) {
        if (text[i] === '{' && text[i + 1] === '{') {
            if (depth === 0) start = i;
            depth++;
            i++;
        } else if (text[i] === '}' && text[i + 1] === '}' && depth > 0) {
            depth--;
            i++;
            if (depth === 0) spans.push({ start, end: i + 1 });
        }
    }
    return spans;
}

/**
 * @param {string} macroText
 * @returns {boolean}
 */
export function isSafeMacro(macroText) {
    return macroNamesIn(macroText).every(name => name !== null && isSafeMacroName(name));
}

/**
 * @param {string} macroText
 * @returns {(string | null)[]} the name of the macro and of each macro inside it; null for one whose name isn't plain
 */
function macroNamesIn(macroText) {
    return [...macroText.matchAll(/\{\{/g)].map(open => macroName(macroText.slice(open.index + 2)));
}

const VARYING_MACRO_NAMES = new Set(['random', 'roll', 'pick', 'time', 'date', 'weekday', 'isotime', 'isodate', 'datetimeformat', 'idleduration', 'idle_duration']);

/**
 * @param {string} macroText
 * @returns {boolean} whether its value may differ each time it is filled in from the same chat: chosen at random, or
 *   read from the clock, by it or a macro inside it
 */
export function isVaryingMacro(macroText) {
    return macroNamesIn(macroText).some(name => name !== null && (VARYING_MACRO_NAMES.has(name.toLowerCase()) || /^time_utc[-+]\d+$/i.test(name)));
}

const MENTION_ABOUT = Object.freeze({ user: '{{persona}}', char: '{{charCreatorNotes}}', charifnotgroup: '{{charCreatorNotes}}' });

/**
 * @param {string} macroName
 * @returns {string | undefined}
 */
export function mentionAboutMacro(macroName) {
    return MENTION_ABOUT[/** @type {keyof typeof MENTION_ABOUT} */ (macroName.toLowerCase())];
}

/**
 * @template {{ about: string }} P
 * @param {P | null} person
 * @param {string} macroName
 * @param {MacroValueOf} valueOf
 * @returns {P | null}
 */
export function withFilledAbout(person, macroName, valueOf) {
    if (!person) return person;
    const source = mentionAboutMacro(macroName);
    const about = source ? valueOf(source) : undefined;
    return { ...person, about: typeof about === 'string' ? about : '' };
}

/**
 * @typedef {import('./macro-pill.js').DisplayedMacro} DisplayedMacro
 * @typedef {(source: string) => string | null | undefined} MacroValueOf
 */

/**
 * @param {string} text
 * @returns {string[]}
 */
export function macrosIn(text) {
    const trimmed = text.replace(TRIM_MACRO, '');
    return topLevelMacroSpans(trimmed).map(({ start, end }) => trimmed.slice(start, end));
}

/**
 * @param {string} text
 * @param {MacroValueOf} valueOf
 * @returns {string}
 */
export function withMacroValues(text, valueOf) {
    const trimmed = text.replace(TRIM_MACRO, '');
    let out = '';
    let cursor = 0;
    for (const { start, end } of topLevelMacroSpans(trimmed)) {
        const source = trimmed.slice(start, end);
        out += trimmed.slice(cursor, start) + (valueOf(source) ?? source);
        cursor = end;
    }
    return out + trimmed.slice(cursor);
}
