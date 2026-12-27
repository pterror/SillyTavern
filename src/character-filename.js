export const characterImageExtensions = ['png', 'webp', 'jpg', 'jpeg'];

/** @param {string} name */
export function isCharacterFilename(name) {
    return /\.(png|webp|jpe?g)$/i.test(name);
}

/** @param {string} name */
export function characterBasename(name) {
    return name.replace(/\.(png|webp|jpe?g)$/i, '');
}
