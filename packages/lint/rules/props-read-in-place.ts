import type { CreateRule } from 'vite-plus/lint/plugins';

const rule: CreateRule = {
    meta: {
        type: 'problem',
        messages: {
            props: 'Read props in place (`props.x`); a prop copied to a variable is read once and stops tracking.',
        },
    },
    create(context) {
        return {
            VariableDeclarator(node) {
                const init = node.init;
                const fromProps =
                    (init?.type === 'Identifier' && init.name === 'props' && node.id.type !== 'Identifier') ||
                    (init?.type === 'MemberExpression' &&
                        init.object.type === 'Identifier' &&
                        init.object.name === 'props');
                if (fromProps) context.report({ node, messageId: 'props' });
            },
        };
    },
};

export default rule;
