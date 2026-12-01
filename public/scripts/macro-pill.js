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
const MAX_PEOPLE_COLUMNS = 3;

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
 * @param {MacroPerson} person
 * @returns {MacroPerson} as a tooltip holds it: what they say shortened
 */
const heldPerson = person => ({ ...person, about: shorten(person.about, ABOUT_LENGTH) });

/**
 * @typedef {object} MacroPillPeople
 * @property {Translate} t
 * @property {boolean} [compact]
 * @property {MacroPerson | null} [person] who a mention names
 * @property {MacroPerson[] | null} [people] who a macro naming a group names, in place of one person
 */

/**
 * @param {DisplayedMacro} macro
 * @param {MacroPillPeople} options
 * @returns {Record<string, string>}
 */
export function macroTooltipAttributes(macro, { t, compact = false, person = null, people = null }) {
    const { kind, note } = macroPillContent(macro, t, compact);
    return {
        ...macroColorAttributes(macro.name, macro.category),
        'data-macro-source': macro.source,
        ...(note ? { 'data-macro-note': note } : {}),
        ...(people?.length ? { 'data-macro-people': JSON.stringify(people.map(heldPerson)) }
            : kind === 'mention' && person ? { 'data-macro-person': JSON.stringify(heldPerson(person)) } : {}),
    };
}

/**
 * @param {DisplayedMacro} macro
 * @param {MacroPillPeople} options
 * @returns {HTMLElement}
 */
export function macroPill(macro, { t, compact = false, person = null, people = null }) {
    macro = { ...macro, category: macro.category ?? (nameMacro(macro.name) ? NAMES_CATEGORY : undefined) };
    const { kind, label, icon } = macroPillContent(macro, t, compact);
    const pill = document.createElement('span');
    pill.className = `macro-pill macro-pill-${kind}`;
    for (const [attribute, value] of Object.entries(macroTooltipAttributes(macro, { t, compact, person, people }))) pill.setAttribute(attribute, value);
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
 * @param {string | null} source the macro naming them; none for a tile among a group's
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
    text.append(name);
    if (source !== null) {
        const code = document.createElement('code');
        code.textContent = source;
        text.append(code);
    }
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

/**
 * The cards of the members a macro naming a group names, one tile each, in a grid that scrolls when they are many
 * @param {MacroPerson[]} people
 * @param {string} source the macro naming them
 * @returns {HTMLElement[]}
 */
export function macroPeopleCards(people, source) {
    const code = document.createElement('code');
    code.textContent = source;
    const grid = document.createElement('div');
    grid.className = 'macro-people';
    grid.style.setProperty('--macro-people-columns', String(Math.min(people.length, MAX_PEOPLE_COLUMNS)));
    grid.append(...people.map(person => macroPersonCard(person, null)));
    return [code, grid];
}

/** @type {(avatar: string) => string} */
let characterAvatarUrl = () => '';

/**
 * @param {(avatar: string) => string} avatarUrl a character's avatar's URL, by its avatar
 */
export function setCharacterAvatarUrl(avatarUrl) {
    characterAvatarUrl = avatarUrl;
}

/**
 * @param {{ avatar: string, name: string, about: string }[] | undefined} members as the values of a scope carry them
 * @returns {MacroPerson[] | null} each member as their tile shows them; none while they aren't known
 */
export function memberPeople(members) {
    return members ? members.map(({ avatar, name, about }) => ({ name, avatarUrl: characterAvatarUrl(avatar), about })) : null;
}
