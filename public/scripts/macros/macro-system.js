import { MacroEngine } from './engine/MacroEngine.js';
import { MacroRegistry, MacroCategory, MacroValueType } from './engine/MacroRegistry.js';
import { MacroLexer } from './engine/MacroLexer.js';
import { MacroParser } from './engine/MacroParser.js';
import { chevrotain, moment, seedrandom, droll } from '../../lib.js';
import { timestampToMoment } from '../utils.js';
import { initMacroEngine, registerBuiltinMacros } from './macro-engine-init.js';
import { MacroCstWalker } from './engine/MacroCstWalker.js';
import { MacroEnvBuilder, pageMacroContext } from './engine/MacroEnvBuilder.js';
import { setPageMacroContext } from '../macro-values.js';
import { setMacroRegistry } from '../macro-pill.js';
import { refreshMacroColors, setMacroList } from '../macro-colors.js';

export { MacroCategory };

initMacroEngine({ chevrotain, moment, seedrandom, droll, timestampToMoment });

/** @typedef {import('./engine/MacroRegistry.js').MacroDefinitionOptions} MacroDefinitionOptions */
/** @typedef {import('./engine/MacroRegistry.js').MacroDefinition} MacroDefinition */
/** @typedef {import('./engine/MacroRegistry.js').MacroUnnamedArgDef} MacroUnnamedArgDef */
/** @typedef {import('./engine/MacroRegistry.js').MacroListSpec} MacroListSpec */
/** @typedef {import('./engine/MacroRegistry.js').MacroHandler} MacroHandler */
/** @typedef {import('./engine/MacroRegistry.js').MacroExecutionContext} MacroExecutionContext */

/** @typedef {import('chevrotain').CstNode} CstNode */
/** @typedef {import('./engine/MacroEnv.types.js').MacroEnv} MacroEnv */
/** @typedef {import('./engine/MacroEnv.types.js').MacroEnvNames} MacroEnvNames */
/** @typedef {import('./engine/MacroEnv.types.js').MacroEnvCharacter} MacroEnvCharacter */
/** @typedef {import('./engine/MacroEnv.types.js').MacroEnvSystem} MacroEnvSystem */
/** @typedef {import('./engine/MacroEnv.types.js').MacroEnvFunctions} MacroEnvFunctions */

export const macros = {
    engine: MacroEngine,
    registry: MacroRegistry,
    envBuilder: MacroEnvBuilder,
    lexer: MacroLexer,
    parser: MacroParser,
    cstWalker: MacroCstWalker,

    category: MacroCategory,
    valueType: MacroValueType,

    register: MacroRegistry.registerMacro.bind(MacroRegistry),
    registerAlias: MacroRegistry.registerMacroAlias.bind(MacroRegistry),
};

/**
 * A macro's category in the registry (MacroCategory), by its name; undefined when no macro has that name.
 * @param {string} name
 * @returns {string | undefined}
 */
function macroCategory(name) {
    return MacroRegistry.getPrimaryMacro(name)?.category;
}

setMacroRegistry({
    categoryOf: macroCategory,
    descriptionOf: name => MacroRegistry.getPrimaryMacro(name)?.description,
    list: () => MacroRegistry.getAllMacros({ excludeAliases: true }).map(macro => ({ name: macro.name, category: macro.category })),
});
setMacroList(() => MacroRegistry.getAllMacros().map(macro => ({ name: macro.name, aliasOf: macro.aliasOf })));
MacroRegistry.onChange(refreshMacroColors);

export function initRegisterMacros() {
    registerBuiltinMacros();
    setPageMacroContext(pageMacroContext);
}
