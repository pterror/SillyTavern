/**
 * What a page is told when a change to a chat isn't made.
 */

export const NO_CHAT = 'That chat is gone.';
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
    'name taken': 'Another bookmark in this chat has that name.',
    'not adjacent': 'Something else is between these messages now.',
    'not on the path': 'That message isn’t in the line this tab shows.',
    'no sibling': 'There is nothing beside it.',
    'no such greeting': 'That greeting is gone.',
    'no content': 'There is nothing to save.',
    'refused to blank stored text': 'A message can’t be emptied. Delete it instead.',
    'an alternative with this text already exists': 'Another swipe already says this.',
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
