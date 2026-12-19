import { baseChatReplace } from './name-substitution.js';
import { wi_anchor_position } from './world-info/result-bucketing.js';

/**
 * @param {string} examplesStr
 * @returns {string[]} blocks, each starting with `<START>`, where the template or chat completion inserts its example separator
 */
export function parseMesExamples(examplesStr) {
    if (!examplesStr || examplesStr.length === 0 || examplesStr === '<START>') {
        return [];
    }
    if (!examplesStr.startsWith('<START>')) {
        examplesStr = '<START>\n' + examplesStr.trim();
    }
    return examplesStr.split(/<START>/gi).slice(1).map(block => `<START>\n${block.trim()}\n`);
}

/**
 * @param {string} mesExamples
 * @param {{ content: string, position: number }[]} worldInfoExamples
 * @param {{ macroContext?: import('./name-substitution.js').NameContext }} options
 * @returns {string[]}
 */
export function exampleBlocks(mesExamples, worldInfoExamples, options = {}) {
    const blocks = parseMesExamples(mesExamples);
    for (const example of worldInfoExamples) {
        if (!example.content || example.content.length === 0) continue;
        const entryBlocks = parseMesExamples(baseChatReplace(example.content, options.macroContext ?? {}));
        if (example.position === wi_anchor_position.before) {
            blocks.unshift(...entryBlocks);
        } else {
            blocks.push(...entryBlocks);
        }
    }
    return blocks;
}
