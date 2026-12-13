import type { CreateRule, ESTree } from 'vite-plus/lint/plugins';

const WRITE_PROPERTIES = new Set(['innerHTML', 'outerHTML']);
const WRITE_METHODS = new Set(['insertAdjacentHTML', 'createContextualFragment', 'setHTMLUnsafe']);
// HTML only on a document: `write` is an ordinary method name elsewhere (`client.write`).
const DOCUMENT_WRITE_METHODS = new Set(['write', 'writeln']);
const DOCUMENTS = new Set(['document', 'ownerDocument', 'contentDocument']);

function propertyName(node: ESTree.Node): string | undefined {
    return node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier'
        ? node.property.name
        : undefined;
}

const isDocument = (node: ESTree.Node): boolean =>
    (node.type === 'Identifier' && DOCUMENTS.has(node.name)) || DOCUMENTS.has(propertyName(node) ?? '');

const rule: CreateRule = {
    meta: { type: 'problem', messages: { html: 'No HTML from strings: build the nodes with a component.' } },
    create(context) {
        return {
            AssignmentExpression(node) {
                const name = propertyName(node.left);
                if (name !== undefined && WRITE_PROPERTIES.has(name)) context.report({ node, messageId: 'html' });
            },
            CallExpression(node) {
                const name = propertyName(node.callee);
                if (name === undefined) return;
                const written =
                    WRITE_METHODS.has(name) ||
                    (DOCUMENT_WRITE_METHODS.has(name) &&
                        node.callee.type === 'MemberExpression' &&
                        isDocument(node.callee.object));
                if (written) context.report({ node, messageId: 'html' });
            },
        };
    },
};

export default rule;
