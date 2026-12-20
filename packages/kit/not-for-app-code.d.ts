// What tsconfig.app.json maps the modules app code may not import to: it exports nothing, so any import from them is
// "has no exported member" (TS2305). A path that resolves to no file would fall back to node_modules.
export {};
