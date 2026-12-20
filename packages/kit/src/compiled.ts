// What app modules' compiled JSX imports (the compiler's `moduleName` for them): only what a tree of components
// compiles to. A native element compiles to `template`, `insert`, `delegateEvents`…, a `ref` to `applyRef`; none is
// here, so the build stops with a missing export. Built-ins are imported by name only when a tag is unbound.
export { createComponent, mergeProps } from '@solidjs/web';
export { For, Show } from './flow.ts';

/**
 * The compiler wraps a prop's condition in a memo made on each read (`get value() { return memo(() => c)() ? a : b }`),
 * and interact reads props inside its tracked effects, where a computed may not be made. App code's memos only read
 * through: a prop's is called at once, and a child hole stays reactive as the function drawChild draws.
 */
export const memo = <T>(compute: () => T): (() => T) => compute;
