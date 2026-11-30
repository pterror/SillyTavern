import { MacroRegistry } from './macros/engine/MacroRegistry.js';
import { formatMacroSignature, macroHelpCategory } from './macros/engine/MacroHelp.js';

/** A plain macro registry snapshot. Help owns filtering, selection, details and keyboard behavior. */
export async function helpEntries() {
    return MacroRegistry.getAllMacros({ excludeHiddenAliases: true }).map(macro => {
        const category = macroHelpCategory(macro.category);
        const args = macro.unnamedArgDefs.map(arg => ({
            name: arg.name, description: String(arg.description ?? ''),
            types: (Array.isArray(arg.type) ? arg.type : [arg.type ?? 'string']).map(String),
            optional: Boolean(arg.optional), multiple: false, defaultValue: arg.defaultValue == null ? null : String(arg.defaultValue),
        }));
        if (macro.list) args.push({ name: 'items', description: `min: ${macro.list.min ?? 0}, max: ${macro.list.max ?? 'unlimited'}`, types: ['list'], optional: !(macro.list.min > 0), multiple: true, defaultValue: null });
        return {
            id: macro.name, signature: formatMacroSignature(macro), description: String(macro.description ?? ''),
            category: category.label, order: category.order, aliasOf: macro.aliasOf ?? null, args,
            aliases: (macro.aliases ?? []).map(alias => ({ name: `{{${alias.alias}}}`, hidden: alias.visible === false })),
            returns: `${Array.isArray(macro.returnType) ? macro.returnType.join(' | ') : macro.returnType ?? 'string'}${macro.returns ? `: ${macro.returns}` : ''}`,
            examples: macro.exampleUsage?.slice() ?? [],
        };
    });
}
