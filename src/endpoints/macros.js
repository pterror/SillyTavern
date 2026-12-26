import { chatContext, pointOfReply } from '../chat-request.js';
import { peopleShown } from '../chats-shown.js';
import { personaNames, scopedContext } from '../message-scope.js';
import { pointOfTab } from '../message-writer.js';
import { playedAt } from '../played.js';
import { presentAt } from '../present.js';
import { deviceHeaderOf, sessionHeaderOf } from '../request-session.js';
import { baseChatReplace, substituteNames } from '../name-substitution.js';
import { idIn, readSettingsFor, settingsContextOf } from '../settings-reads.js';
import { userStore } from '../user-stores.js';
import { nameMacroOf, nameMacrosIn } from '../../public/scripts/name-macros.js';

/** @typedef {import('@st/protocol/voice').PersonAbout} PersonAbout */

/**
 * Whom name macros mean, as shown at them: `about` of a character is `characterAbout`, of the one the user plays the
 * card's description. `char`: all present where `{{char}}` is everyone there.
 * @typedef {NonNullable<import('@st/protocol/voice').NameValues['about']>} MentionAbout
 */

/**
 * Values of name macros, and their pill descriptions.
 * @typedef {object} ScopeNames
 * @property {import('../name-substitution.js').NameContext} names
 * @property {Required<MentionAbout>} about
 */

/**
 * Where a text is: at a point of a chat, or with a character's card.
 * @typedef {object} MacroPlace
 * @property {import('../chat-request.js').ChatContext | null} [chat]
 * @property {import('../held.js').Point} [point] default: where the tab is
 * @property {bigint | null} [character] who `{{char}}` is where the scope doesn't say
 * @property {{ actsFor: string, device: string | null } | null} [tab] default the chat's
 */

const nonEmpty = (/** @type {unknown} */ value) => (typeof value === 'string' && value !== '' ? value : null);

/**
 * @param {any} request
 * @param {{ history?: unknown, node_id?: unknown, character?: unknown, speaker?: unknown, persona?: unknown, user?: unknown }} [body]
 *   a `MacroPlace` and a `TextScope`; without a history, the card of `character`
 * @returns {Promise<ScopeNames>}
 */
export async function previewNames(request, body = request.body ?? {}) {
    const chat = nonEmpty(body.history) === null ? null : await chatContext(request, body.history);
    return scopeNamesOf(request.user.directories, {
        chat, ...(chat && body.node_id !== undefined ? { point: await pointOfReply(chat, { nodeId: nonEmpty(body.node_id) }) } : {}), character: idIn(body.character),
        tab: { actsFor: sessionHeaderOf(request) ?? 'none', device: deviceHeaderOf(request) },
    }, { speaker: typeof body.speaker === 'string' ? body.speaker : null, persona: nonEmpty(body.persona), user: nonEmpty(body.user) });
}

/**
 * Text shown for a character mention: `creator_notes`, else `description`.
 * @param {Record<string, any> | null | undefined} card
 * @returns {string}
 */
function characterAbout(card) {
    const notes = String(card?.data?.creator_notes ?? card?.creatorcomment ?? '').trim();
    return notes || String(card?.data?.description ?? card?.description ?? '').trim();
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {MacroPlace} place
 * @param {import('../message-scope.js').TextScope} [scope]
 * @returns {Promise<ScopeNames>}
 */
export async function scopeNamesOf(directories, { chat = null, point: named, character = null, tab = chat?.tab ?? null }, scope = { speaker: null, persona: null, user: null }) {
    const { lib, people } = await userStore(directories);
    const point = chat === null ? null : named ?? await pointOfTab(chat);
    const present = await presentAt(lib, point, { speaker: character, shown: true });
    const { username } = /** @type {Record<string, any>} */ (readSettingsFor(directories, await settingsContextOf(directories, { character, point, tab }), ['username']));
    const played = idIn(scope.persona) ?? (scope.user === null ? (await playedAt(directories, { point, character, tab })).id : null);
    const personas = await personaNames(people, played === null ? [] : [played]);
    const own = {
        name1: (played === null ? null : nonEmpty(personas[String(played)]?.name)) ?? nonEmpty(username) ?? 'User',
        name2: present.speaker?.name ?? present.title, severalPresent: present.several, presentNames: present.people.map(person => person.name).filter(Boolean),
    };
    const names = scopedContext(own, scope, personas);
    const shown = present.speaker && !present.people.some(person => person.id === present.speaker?.id) ? [...present.people, present.speaker] : present.people;
    const [user, ...cards] = await lib.cardsWith([played, ...shown.map(person => person.id)], ['creator_notes', 'description'], { shown: true });
    const abouts = new Map(shown.map((person, i) => [person.id, baseChatReplace(characterAbout(cards[i]?.card), { ...names, name2: person.name || undefined }) ?? '']));
    const mentioned = present.people.find(person => person.name === names.name2) ?? present.speaker;
    const pictures = await peopleShown(lib, [...new Set([...present.people.map(person => person.id), ...(mentioned ? [mentioned.id] : []), ...(played === null ? [] : [played])])]);
    const pictureOf = (/** @type {bigint | null | undefined} */ id) => (id == null ? null : pictures.get(id)?.picture ?? null);
    /** @type {PersonAbout[]} */
    const members = present.people.map(({ id, name }) => ({ picture: pictureOf(id), name, about: abouts.get(id) ?? '' }));
    return {
        names,
        about: {
            user: baseChatReplace(user?.card.data?.description?.trim(), { ...names, name2: mentioned?.name || undefined }) ?? '',
            char: present.speaker === null && scope.speaker === null ? members : mentioned ? abouts.get(mentioned.id) ?? '' : '',
            group: members,
            pictures: { user: pictureOf(played), char: pictureOf(mentioned?.id) },
        },
    };
}

/**
 * @param {ScopeNames} scope
 * @param {string[]} macros
 * @returns {{ values: (string | null)[], about: MentionAbout }} value per name macro (null for other macros), and
 *   descriptions for the ones present
 */
function macroValues({ names, about }, macros) {
    const named = macros.map(nameMacroOf);
    return {
        values: macros.map((macro, i) => (named[i] ? substituteNames(macro, names) : null)),
        about: {
            ...(named.includes('user') ? { user: about.user } : {}),
            ...(named.includes('char') ? { char: about.char } : {}),
            ...(named.includes('group') ? { group: about.group } : {}),
            ...(named.includes('user') || named.includes('char') ? { pictures: about.pictures } : {}),
        },
    };
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {MacroPlace} place
 * @param {import('../message-scope.js').TextScope} scope
 * @param {string[]} macros
 * @returns {Promise<{ values: (string | null)[], about: MentionAbout }>}
 */
export async function macroValuesIn(directories, place, scope, macros) {
    return macros.length ? macroValues(await scopeNamesOf(directories, place, scope), macros) : { values: [], about: {} };
}

/**
 * @param {any} request
 * @param {Parameters<typeof previewNames>[1]} scope
 * @param {string[]} texts
 * @returns {Promise<string[]>} `texts` with name macros substituted
 */
export async function withNamesFilled(request, scope, texts) {
    if (!texts.some(text => nameMacrosIn(text).length)) return texts;
    const { names } = await previewNames(request, scope);
    return texts.map(text => substituteNames(text, names));
}
