// interact's renderer puts its placing style in the head of the document a widget draws in, every draw; Solid draws a
// part inside another while it is still in the template contents document (one per document, shared by every
// template), which Chrome makes without a head. Given one, the style lands there until the part is in the page.
// TODO: drop once interact keeps the style only in a document that has a head.
const inert = document.createElement('template').content.ownerDocument;
// The DOM's types say every document has a head and a root element; this one has neither.
if ((inert.head as HTMLHeadElement | null) === null) {
    const root = (inert.documentElement as HTMLElement | null) ?? inert.appendChild(inert.createElement('html'));
    root.appendChild(inert.createElement('head'));
}
