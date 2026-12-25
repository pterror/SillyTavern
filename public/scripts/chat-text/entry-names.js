/**
 * Entry names in a text, drawn as names and opened by `../activations.js`.
 * @param {string} text
 * @param {readonly import('@st/chats/protocol').NamedEntry[]} entries
 * @param {import('/ui/entry.js').NewUi['names']['inline']} inlineName
 * @returns {import('@pterror/interact-text/viewer').Range[]}
 */
export function entryNameRanges(text, entries, inlineName) {
    return entries.flatMap(({ from, to, entry, world, picture }) => {
        if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= text.length && from < to)) return [];
        const [box, name] = inlineName(entry, picture);
        return [
            { from, to, class: `${box.class} chat-name`, attributes: { ...box.attributes, 'data-world': world, tabindex: '0', role: 'link' } },
            { from, to, class: name.class, attributes: name.attributes },
        ];
    });
}
