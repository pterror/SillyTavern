// Vite's `?inline`: the stylesheet's text, with its @imports inlined.
declare module '*.css?inline' {
    const css: string;
    export default css;
}
