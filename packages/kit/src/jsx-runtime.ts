import type { View } from './view.ts';

export type { Child, View } from './view.ts';

// App code's JSX (`"jsxImportSource": "@st/kit"`): a tag is a kit component or one made of them, never an element;
// no attribute exists but a component's props.
export declare namespace JSX {
    type Element = View;
    type ElementType = (props: any) => View;
    // oxlint-disable-next-line typescript/no-empty-interface
    interface IntrinsicElements {}
    interface ElementChildrenAttribute {
        children: {};
    }
    // oxlint-disable-next-line typescript/no-empty-interface
    interface IntrinsicAttributes {}
}
