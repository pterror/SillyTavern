import { DOMPurify } from '../lib.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { MacroRegistry } from './macros/engine/MacroRegistry.js';
import { formatMacroSignature, macroHelpCategory } from './macros/engine/MacroHelp.js';

/** Plain registry snapshots. Help owns filtering, selection, details and keyboard behavior. */
export async function helpEntries(kind) {
    if (kind === 'slash') {
        return Object.entries(SlashCommandParser.commands).filter(([key, command]) => key === command.name).map(([, command]) => ({
            id: command.name, signature: `/${command.name}`,
            description: String(DOMPurify.sanitize(command.helpString ?? '', { ALLOWED_TAGS: [], ALLOWED_ATTR: [] })),
            html: String(DOMPurify.sanitize(command.helpString ?? '')),
            category: '', order: 0, aliasOf: null, rawQuotes: Boolean(command.rawQuotes),
            aliases: (command.aliases ?? []).map(name => ({ name: `/${name}`, hidden: false })),
            args: [...command.namedArgumentList.map(arg => ({ arg, name: arg.name })), ...command.unnamedArgumentList.map((arg, i) => ({ arg, name: `argument ${i + 1}` }))].map(({ arg, name }) => ({
                name, description: String(DOMPurify.sanitize(arg.description ?? '', { ALLOWED_TAGS: [], ALLOWED_ATTR: [] })), html: String(DOMPurify.sanitize(arg.description ?? '')), types: arg.typeList.map(String),
                values: arg.enumList.map(value => String(value.value)), optional: !arg.isRequired,
                multiple: Boolean(arg.acceptsMultiple), defaultValue: arg.defaultValue == null ? null : String(arg.defaultValue),
            })),
            returns: String(command.returns ?? 'void'), examples: [],
        }));
    }
    return MacroRegistry.getAllMacros({ excludeHiddenAliases: true }).map(macro => {
        const category = macroHelpCategory(macro.category);
        const args = macro.unnamedArgDefs.map(arg => ({
            name: arg.name, description: String(arg.description ?? ''), html: null,
            types: (Array.isArray(arg.type) ? arg.type : [arg.type ?? 'string']).map(String), values: [],
            optional: Boolean(arg.optional), multiple: false, defaultValue: arg.defaultValue == null ? null : String(arg.defaultValue),
        }));
        if (macro.list) args.push({ name: 'items', description: `min: ${macro.list.min ?? 0}, max: ${macro.list.max ?? 'unlimited'}`, html: null, types: ['list'], values: [], optional: !(macro.list.min > 0), multiple: true, defaultValue: null });
        return {
            id: macro.name, signature: formatMacroSignature(macro), description: String(macro.description ?? ''), html: null,
            category: category.label, order: category.order, aliasOf: macro.aliasOf ?? null, rawQuotes: false, args,
            aliases: (macro.aliases ?? []).map(alias => ({ name: `{{${alias.alias}}}`, hidden: alias.visible === false })),
            returns: `${Array.isArray(macro.returnType) ? macro.returnType.join(' | ') : macro.returnType ?? 'string'}${macro.returns ? `: ${macro.returns}` : ''}`,
            examples: macro.exampleUsage?.slice() ?? [],
        };
    });
}
