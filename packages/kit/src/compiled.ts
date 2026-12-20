// What app modules' compiled JSX imports (the compiler's `moduleName` for them): only what a tree of components
// compiles to. A native element compiles to `template`, `insert`, `delegateEvents`…, a `ref` to `applyRef`; none is
// here, so the build stops with a missing export. Built-ins are imported by name only when a tag is unbound.
export { createComponent, memo, mergeProps } from '@solidjs/web';
export { For, Show } from './flow.ts';
