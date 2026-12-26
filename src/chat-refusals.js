/**
 * What a page is told when a change to a history isn't made.
 */

export const NO_HISTORY = 'What you were at is gone.';
export const NO_MESSAGE = 'That message is gone.';
export const NO_CHARACTER = 'That character is gone.';

/** By the reason `ChatEngine` gives. */
const SAID = Object.freeze({
    'unknown node': NO_MESSAGE,
    'unknown message': NO_MESSAGE,
    'unknown anchor': NO_MESSAGE,
    'unknown after node': NO_MESSAGE,
    'unknown before node': NO_MESSAGE,
    'unknown bookmark': 'That bookmark is gone.',
    'not adjacent': 'Something else is between these messages now.',
    'not on the path': 'That isn’t in the line this tab shows.',
    'shown at the start': 'A start always shows one of its greetings. Show another one, or delete this one from all lines.',
    'no sibling': 'There is nothing beside it.',
    'no such greeting': 'That greeting is gone.',
    'no content': 'There is nothing to save.',
    'refused to blank stored text': 'A message can’t be emptied. Delete it instead.',
    'an alternative with this text already exists': 'Another swipe already says this.',
    'the same message': 'Only a message that says something else can be for one line alone. Change it in all of them, or change the text too.',
    'nothing back': 'There is nothing to go back to.',
    'nothing forward': 'There is nothing to go forward to.',
    'moved meanwhile': 'The tab went elsewhere meanwhile.',
});

/**
 * @param {string | undefined} reason
 * @returns {{ refused: string }}
 */
export const refusedFor = reason => ({ refused: SAID[/** @type {keyof typeof SAID} */ (reason)] ?? `Couldn’t do that: ${reason ?? 'unknown reason'}` });

/**
 * @param {{ ok: boolean, reason?: string }} done
 * @returns {import('@st/chats/server').Written}
 */
export const said = done => (done.ok ? {} : refusedFor(done.reason));
