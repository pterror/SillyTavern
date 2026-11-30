import { renderedText, PLAIN_TEXT } from './chat-text/surface.js';

/** @typedef {(strings: TemplateStringsArray, ...values: any[]) => string} Translate */

const NAMES_CATEGORY = 'names';

/** The name macros, with what each stands for */
const NAME_MACROS = Object.freeze([
    { name: 'user', description: 'Your current Persona username.' },
    { name: 'char', description: 'The character\'s name.' },
    { name: 'group', description: 'Comma-separated list of group member names (including muted) or the character name in solo chats.' },
]);

/**
 * @param {string | null | undefined} name
 * @returns {{ name: string, description: string } | undefined}
 */
const nameMacro = name => NAME_MACROS.find(macro => macro.name === name?.toLowerCase());

/** @returns {{ name: string, category: string }[]} */
export function registeredMacros() {
    return NAME_MACROS.map(({ name }) => ({ name, category: NAMES_CATEGORY }));
}

/**
 * @param {string | null | undefined} name
 * @returns {HTMLElement[]}
 */
export function macroDescription(name) {
    const description = nameMacro(name)?.description;
    if (!description) return [];
    const line = document.createElement('div');
    line.className = 'macro-description';
    line.textContent = description;
    return [line];
}

/**
 * @param {string | undefined} name
 * @param {string | undefined} category
 * @returns {Record<string, string>}
 */
function macroColorAttributes(name, category) {
    category ??= nameMacro(name) ? NAMES_CATEGORY : undefined;
    return {
        ...(category ? { 'data-macro-category': category } : {}),
        ...(name ? { 'data-macro-name': name } : {}),
    };
}

const MAX_LABEL_LENGTH = 24;
const TOOLTIP_VALUE_LENGTH = 200;
const ABOUT_LENGTH = 600;

const CATEGORY_ICONS = Object.freeze({ [NAMES_CATEGORY]: 'fa-user' });
const DEFAULT_ICON = 'fa-code';
const MENTIONS = new Set(['user', 'char']);

/**
 * @typedef {object} DisplayedMacro
 * @property {string} source
 * @property {string} [name]
 * @property {string} [category]
 * @property {string | null} [value] null when only known when sent; none when the text came without it
 */

/**
 * @param {string} text
 * @param {number} length
 */
function shorten(text, length) {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

/**
 * @param {string} source
 */
function describe(source) {
    return source.replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '').split('::').map(part => part.trim()).filter(Boolean).join(' · ');
}

/**
 * @param {DisplayedMacro} macro
 * @param {Translate} t
 * @param {boolean} [compact]
 * @returns {{ kind: 'mention' | 'value' | 'empty' | 'later' | 'unknown', label: string, icon: string | null, note: string }}
 */
export function macroPillContent({ source, name, category, value }, t, compact = false) {
    const icon = CATEGORY_ICONS[/** @type {keyof typeof CATEGORY_ICONS} */ (category)] ?? DEFAULT_ICON;
    if (value === undefined) {
        return { kind: 'unknown', label: shorten(describe(source), MAX_LABEL_LENGTH), icon, note: '' };
    }
    if (value === null) {
        return { kind: 'later', label: shorten(describe(source), MAX_LABEL_LENGTH), icon, note: t`Filled in when sent` };
    }
    if (value.trim() === '') {
        return { kind: 'empty', label: shorten(describe(source), MAX_LABEL_LENGTH), icon, note: t`Sends nothing` };
    }
    if (MENTIONS.has(name?.toLowerCase() ?? '')) {
        return { kind: 'mention', label: value, icon: null, note: '' };
    }
    const label = compact ? shorten(value, MAX_LABEL_LENGTH) : value;
    return { kind: 'value', label, icon, note: label === value ? '' : shorten(value, TOOLTIP_VALUE_LENGTH) };
}

/**
 * @param {DisplayedMacro} macro
 * @param {{ t: Translate, compact?: boolean, person?: MacroPerson | null }} options
 * @returns {Record<string, string>}
 */
export function macroTooltipAttributes(macro, { t, compact = false, person = null }) {
    const { kind, note } = macroPillContent(macro, t, compact);
    return {
        ...macroColorAttributes(macro.name, macro.category),
        'data-macro-source': macro.source,
        ...(note ? { 'data-macro-note': note } : {}),
        ...(kind === 'mention' && person ? { 'data-macro-person': JSON.stringify({ ...person, about: shorten(person.about, ABOUT_LENGTH) }) } : {}),
    };
}

/**
 * @param {DisplayedMacro} macro
 * @param {{ t: Translate, compact?: boolean, person?: MacroPerson | null }} options
 * @returns {HTMLElement}
 */
export function macroPill(macro, { t, compact = false, person = null }) {
    macro = { ...macro, category: macro.category ?? (nameMacro(macro.name) ? NAMES_CATEGORY : undefined) };
    const { kind, label, icon } = macroPillContent(macro, t, compact);
    const pill = document.createElement('span');
    pill.className = `macro-pill macro-pill-${kind}`;
    for (const [attribute, value] of Object.entries(macroTooltipAttributes(macro, { t, compact, person }))) pill.setAttribute(attribute, value);
    if (icon) {
        const i = document.createElement('i');
        i.className = `macro-pill-icon fa-solid ${icon}`;
        i.setAttribute('aria-hidden', 'true');
        pill.append(i);
    }
    pill.append(label);
    return pill;
}

/**
 * @typedef {object} MacroPerson
 * @property {string} name
 * @property {string} avatarUrl
 * @property {string} about
 */

/**
 * @param {MacroPerson} person
 * @param {string} source
 * @returns {HTMLElement}
 */
export function macroPersonCard(person, source) {
    const card = document.createElement('div');
    card.className = 'macro-person-card';
    const avatar = document.createElement('img');
    avatar.className = 'macro-person-avatar';
    avatar.src = person.avatarUrl;
    avatar.alt = '';
    const text = document.createElement('div');
    text.className = 'macro-person-text';
    const name = document.createElement('div');
    name.className = 'macro-person-name';
    name.textContent = person.name;
    const code = document.createElement('code');
    code.textContent = source;
    text.append(name, code);
    if (person.about.trim()) {
        const about = document.createElement('div');
        about.className = 'macro-person-about';
        about.append(renderedText(person.about, PLAIN_TEXT));
        text.append(about);
    }
    card.append(avatar, text);
    return card;
}

/**
 * @template {{ about: string }} P
 * @param {P | null} person
 * @param {string} macroName
 * @param {(macroName: string) => string | undefined} aboutOf what a mention says, by its macro's name
 * @returns {P | null} the person with what the mention says about them
 */
export function withFilledAbout(person, macroName, aboutOf) {
    if (!person) return person;
    const about = aboutOf(macroName);
    return { ...person, about: typeof about === 'string' ? about : '' };
}
