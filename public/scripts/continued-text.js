/**
 * The text a continue's new text is joined onto: the continued message's text, followed by the chat completion
 * continue postfix unless that text already ends with a space (as upstream's page joins them).
 * @param {string} text The continued message's text
 * @param {string} postfix The continue postfix; '' for connections other than chat completion
 * @returns {string}
 */
export function continuedText(text, postfix) {
    return postfix && !text.endsWith(' ') ? text + postfix : text;
}
