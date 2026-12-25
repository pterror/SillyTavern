import { Message } from './chat-message.js';
import { substituteNames } from '../name-substitution.js';
import { character_names_behavior } from '../chat-completion-messages.js';
import {
    TOOL_REASONING_MODES,
    isToolCallingSupported,
    canPerformToolCalls,
    getEffectiveToolReasoningMode,
    isReasoningSignatureSupported,
    isInterleavedReasoningProvider,
} from '../chat-completion-tool-capabilities.js';
import { promptParts } from '../prompt-itemization.js';
import { collectSections, fitBudget, place, renderChat } from './model.js';
import { leftOutParts, sectionsOfLayout } from './layout.js';
import './providers.js';

/** @typedef {import('./model.js').Section} Section */
/** @typedef {import('./injections.js').PositionedEntry} PositionedEntry */

const PRIMING_TOKENS = 3;

/**
 * @param {string} name
 * @returns {boolean}
 */
function isValidChatCompletionName(name) {
    return /^[a-zA-Z0-9_]{1,64}$/.test(name);
}

/**
 * @param {string} name
 * @returns {string}
 */
export function sanitizeChatCompletionName(name) {
    return name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 64);
}

/**
 * @typedef {object} ChatCompletionPromptInput
 * @property {string} [charDescription]
 * @property {string} [charPersonality]
 * @property {string} [scenario]
 * @property {string[]} [worldInfoBeforeEntries]
 * @property {string[]} [worldInfoAfterEntries]
 * @property {Record<string, string[]>} [outletEntries]
 * @property {string} [bias]
 * @property {string} [type]
 * @property {string} [quietPrompt]
 * @property {string} [quietImage]
 * @property {PositionedEntry[]} [entries]
 * @property {string} [cyclePrompt]
 * @property {string} [cardSystemPrompt] the character's, if preferred to `sysprompt.content`
 * @property {string} [cardPostHistory] likewise for `sysprompt.post_history`
 * @property {object[]} messages Newest first, from `buildChatCompletionMessages()`, text already through `filledChat()`.
 * @property {object[][]} [messageExamples]
 * @property {import('./chat-message.js').TokenHandler} tokenHandler
 * @property {number} maxContext
 * @property {number} maxTokens
 * @property {boolean} [squashSystemMessages]
 * @property {string} [groupNudgePrompt]
 * @property {string} [impersonationPrompt]
 * @property {string} [personaDescription] '' when it goes elsewhere than its place
 * @property {{ enabled?: boolean, content?: string, post_history?: string }} [sysprompt]
 * @property {readonly import('@st/settings/prompt-layout').LayoutSection[]} layout
 * @property {string[]} [presentNames]
 * @property {import('../name-substitution.js').NameContext} [macroContext]
 * @property {string} [mainApi]
 * @property {any} [settings]
 * @property {string} [source] chat completion source
 * @property {string} [postProcessing] prompt post-processing mode
 * @property {string} [model]
 * @property {any[]} [modelList]
 * @property {boolean} [canUseToolsOverride]
 * @property {boolean} [includeSignatureOverride]
 * @property {string} [toolReasoningModeOverride]
 * @property {boolean} [includeToolReasoningOverride]
 * @property {boolean} [imageInlining]
 * @property {boolean} [videoInlining]
 * @property {boolean} [audioInlining]
 * @property {string} [imageQuality]
 * @property {{userImages?: string}} [directories]
 * @property {number} [toolBudgetTokens]
 * @property {boolean} [continuePrefill]
 * @property {boolean} [namesInCompletion]
 * @property {boolean} [pinExamples]
 * @property {{ severalPresent?: boolean, newChatPrompt?: string, newGroupChatPrompt?: string, continueNudgePrompt?: string, sendIfEmpty?: string, namesBehavior?: string }} [historyOptions]
 * @property {string} [newExampleChatPrompt]
 */

/**
 * @typedef {object} ChatPromptItemization
 * @property {number} messages_count
 * @property {number} examples_count
 * @property {number} total
 * @property {import('../prompt-itemization.js').PromptPart[]} parts
 * @property {import('../prompt-itemization.js').LeftOutPart[]} [left_out]
 */

/**
 * @param {ChatCompletionPromptInput} input
 * @returns {Promise<{ chat: object[]|null, itemize: (() => Promise<ChatPromptItemization>)|null, canUseTools: boolean, canPerformToolCalls: boolean }>}
 */
export async function buildChatCompletionPrompt({
    charDescription, charPersonality, scenario, worldInfoBeforeEntries = [], worldInfoAfterEntries = [], outletEntries = {}, bias, type,
    quietPrompt, quietImage, entries = [], cyclePrompt, cardSystemPrompt, cardPostHistory,
    messages, messageExamples = [], tokenHandler, maxContext, maxTokens,
    squashSystemMessages = false, groupNudgePrompt, impersonationPrompt,
    personaDescription, sysprompt, layout,
    presentNames = [], macroContext = {},
    mainApi, settings = {}, source, postProcessing, model, modelList,
    canUseToolsOverride, includeSignatureOverride, toolReasoningModeOverride, includeToolReasoningOverride,
    imageInlining = false, videoInlining = false, audioInlining = false, imageQuality = 'auto', directories,
    toolBudgetTokens = 0, continuePrefill = false, namesInCompletion = false,
    pinExamples = false, historyOptions = {}, newExampleChatPrompt = '',
}) {
    if (!tokenHandler) throw new Error('buildChatCompletionPrompt: tokenHandler is required');

    const canUseTools = canUseToolsOverride ?? isToolCallingSupported({ mainApi, settings, source, postProcessing, model, modelList });
    const includeSignature = includeSignatureOverride ?? isReasoningSignatureSupported(source, model);
    const toolReasoningMode = toolReasoningModeOverride ?? (isInterleavedReasoningProvider(String(source)) ? getEffectiveToolReasoningMode(settings) : TOOL_REASONING_MODES.DISABLED);
    const includeToolReasoning = includeToolReasoningOverride ?? (toolReasoningMode !== TOOL_REASONING_MODES.DISABLED);
    const resolvedCanPerformToolCalls = canPerformToolCalls({ type, mainApi, settings, source, postProcessing, model, modelList });
    const chatCompletionSource = source;
    const severalPresent = Boolean(historyOptions.severalPresent);

    const groupContext = presentNames.length > 0 ? { ...macroContext, group: presentNames.join(', ') } : macroContext;
    const prepare = (/** @type {string|undefined} */ content) => substituteNames(content ?? '', groupContext);

    const historyMessages = [...messages];

    /** @type {any} */
    let prefillMessage = null;
    if (type === 'continue' && continuePrefill && historyMessages.length) prefillMessage = historyMessages.shift();
    const oldestFirst = historyMessages.slice().reverse();

    /** @type {any} */
    let continuedMessage = null;
    const continuing = type === 'continue' && Boolean(cyclePrompt) && !continuePrefill;
    if (continuing && oldestFirst.length) continuedMessage = oldestFirst.pop();

    const { placed, inChat, leftOut } = sectionsOfLayout(layout, {
        type, substitute: prepare, fromEnd: depth => (continuedMessage ? Math.max(depth - 1, 0) : depth),
        content: {
            sysprompt, cardSystemPrompt, cardPostHistory, charDescription, charPersonality, scenario, personaDescription,
            worldInfoBefore: worldInfoBeforeEntries, worldInfoAfter: worldInfoAfterEntries, entries,
            messageCount: messages.length, exampleCount: messageExamples.length,
        },
    });
    const hasHistory = placed.some(({ kind }) => kind === 'history');
    /** @type {Section[]} */
    const sections = placed.flatMap((each, order) => {
        if (each.kind === 'history') return [{ id: 'history', order, provider: 'history', budget: 'trim', trimFrom: 'start', priority: 0 }];
        if (each.kind === 'examples') return [{ id: 'examples', order, provider: 'examples', budget: 'trim', trimFrom: 'end', priority: pinExamples ? -1 : 1 }];
        const [root, ...rest] = each.sections;
        return [{ ...root, order }, ...rest];
    });
    sections.push(...inChat);
    if (bias?.trim()) sections.push({ id: 'bias', order: placed.length, role: 'assistant', text: prepare(bias), part: 'bias', squash: true });

    const working = workingRoles(oldestFirst, sections.filter(s => s.parent === 'history' && s.at?.fromEnd !== undefined));
    const lastUserIdx = working.findLastIndex(x => x.role === 'user');
    const namesBehavior = historyOptions.namesBehavior ?? character_names_behavior.NONE;
    const historyState = {
        format: 'chat',
        messages: oldestFirst.map((message) => {
            const promptIdx = working.findIndex(x => x.message === message);
            if (canUseTools && Array.isArray(message.invocations)) {
                const invocations = toolInvocations(message, promptIdx, working, lastUserIdx, toolReasoningMode);
                return {
                    role: message.role, content: '',
                    parts: [
                        { role: message.role, data: { kind: 'toolCall', invocations, includeSignature, includeToolReasoning } },
                        ...invocations.map(invocation => ({ role: 'tool', data: { kind: 'toolResult', id: invocation.id, result: invocation.result || '[No content]' } })),
                    ],
                };
            }
            return {
                role: message.role,
                content: message.content ?? '',
                data: {
                    kind: 'message',
                    name: namesBehavior === character_names_behavior.COMPLETION && message.name
                        ? (isValidChatCompletionName(message.name) ? message.name : sanitizeChatCompletionName(message.name)) : undefined,
                    media: message.media, mediaDisplay: message.mediaDisplay, mediaIndex: message.mediaIndex,
                    signature: includeSignature && message.signature ? message.signature : undefined,
                },
            };
        }),
    };

    if (hasHistory) {
        const newChat = severalPresent ? historyOptions.newGroupChatPrompt : historyOptions.newChatPrompt;
        sections.push({ id: 'history:start', parent: 'history', at: { first: true }, role: 'system', text: substituteNames(newChat ?? '', macroContext), squash: false, part: 'chat_start' });
        const last = working[working.length - 1];
        if (last && last.role === 'assistant' && historyOptions.sendIfEmpty) {
            sections.push({ id: 'history:empty-reply', parent: 'history', order: 1, role: 'user', text: historyOptions.sendIfEmpty, budget: 'drop', priority: -2, part: 'chat_history', squash: true });
        }
        if (severalPresent && type !== 'impersonate') {
            sections.push({ id: 'history:group-nudge', parent: 'history', order: 2, role: 'system', text: substituteNames(groupNudgePrompt ?? '', macroContext), squash: false, part: 'nudge' });
        }
    }

    const tail = placed.length + 1;
    if (continuing && hasHistory) {
        sections.push({ id: 'continued', order: tail });
        if (continuedMessage) sections.push({ id: 'continued:message', parent: 'continued', order: 0, role: continuedMessage.role, text: continuedMessage.content ?? '', part: 'chat_history', squash: true });
        sections.push({ id: 'continued:nudge', parent: 'continued', order: 1, role: 'system', text: substituteNames(historyOptions.continueNudgePrompt ?? '', macroContext), part: 'nudge', squash: true });
    }

    const controls = 'controls';
    sections.push({ id: controls, order: tail + 1 });
    if (type === 'impersonate') {
        sections.push({ id: 'control:impersonate', parent: controls, order: 0, role: 'system', text: substituteNames(impersonationPrompt ?? '', macroContext), part: 'impersonate', squash: true });
    }
    if (quietPrompt) {
        sections.push({
            id: 'control:quiet', parent: controls, order: 1, role: 'system', text: prepare(quietPrompt), part: 'other_prompts', squash: true,
            data: { kind: 'message', image: imageInlining && quietImage ? quietImage : undefined },
        });
    }
    if (prefillMessage) {
        sections.push({
            id: 'control:continue', parent: controls, order: 2, role: prefillMessage.role,
            text: prefillMessage.content, part: 'chat_history', squash: true,
            data: { kind: 'raw', name: prefillMessage.name && namesInCompletion ? sanitizeChatCompletionName(prefillMessage.name) : undefined },
        });
    }

    for (const [name, texts] of Object.entries(outletEntries)) {
        texts.forEach((text, i) => sections.push({ id: `lore:outlet:${name}:${i}`, parent: `outlet:${name}`, order: i, text, part: 'world_info' }));
    }

    const exampleSeparator = substituteNames(newExampleChatPrompt, macroContext);
    const examplesState = {
        format: 'chat', separator: exampleSeparator,
        blocks: Array.isArray(messageExamples) ? messageExamples.map(block => block.map(prompt => ({ role: 'system', content: prompt.content || '', name: prompt.name }))) : [],
    };

    const collected = await collectSections(sections, { type }, { history: historyState, examples: examplesState });
    const { root, unplaced, byId } = place(collected);
    const left = leftOutParts([...leftOut, ...unplaced.flatMap(({ id }) => byId.get(id) ?? [])]);

    /** @type {Map<string, Message>} */
    const built = new Map();
    const toMessage = async (/** @type {import('./model.js').ChatSpec} */ spec) => {
        const cached = built.get(spec.section.id);
        if (cached) return cached;
        const data = spec.section.data ?? {};
        let message;
        if (data.kind === 'toolCall') {
            message = await Message.createAsync(spec.role, undefined, `toolCall-${spec.section.id}`, tokenHandler);
            await message.setToolCalls(data.invocations, data.includeSignature, data.includeToolReasoning, tokenHandler);
        } else if (data.kind === 'toolResult') {
            message = await Message.createAsync('tool', data.result, data.id, tokenHandler);
        } else {
            message = await Message.createAsync(spec.role, spec.content, spec.section.id, tokenHandler);
            if (data.alwaysName || spec.section.name !== undefined) await message.setName(spec.section.name, tokenHandler);
            if (data.name) await message.setName(data.name, tokenHandler);
            if (data.signature) message.signature = data.signature;
            await inlineMedia(message, data, { imageInlining, videoInlining, audioInlining, imageQuality, chatCompletionSource, directories });
        }
        built.set(spec.section.id, message);
        return message;
    };
    const isSent = (/** @type {Message} */ message) => Boolean(message.content || message.tool_calls);

    const reserve = PRIMING_TOKENS + (toolBudgetTokens > 0 ? toolBudgetTokens : 0);
    const { rendered } = await fitBudget(root, {
        budget: maxContext - maxTokens,
        render: async (excluded, unitOf) => renderChat(root, { excluded, unitOf }),
        measure: async (full) => {
            let kept = reserve;

            /** @type {Map<string, number>} */
            const units = new Map();

            /** @type {Map<string, number>} */
            const keptBySection = new Map();
            for (const spec of full.specs) {
                const message = await toMessage(spec);
                if (spec.unit === null) {
                    kept += message.getTokens();
                    keptBySection.set(spec.section.id, (keptBySection.get(spec.section.id) ?? 0) + message.getTokens());
                } else {
                    units.set(spec.unit, (units.get(spec.unit) ?? 0) + message.getTokens());
                }
            }
            return { kept, units, describeKept: async () => [...keptBySection].map(([id, tokens]) => ({ id, tokens })) };
        },
    });

    /** @type {{ spec: import('./model.js').ChatSpec, message: Message }[]} */
    const sent = [];
    for (const spec of rendered.specs) {
        const message = await toMessage(spec);
        if (isSent(message)) sent.push({ spec, message });
    }

    const counted = itemizedParts(sent);
    const total = sent.reduce((sum, item) => sum + item.message.getTokens(), 0);
    const itemize = async () => ({ ...counted, total, ...(left.length > 0 ? { left_out: left } : {}) });

    const final = squashSystemMessages ? await squash(sent, tokenHandler) : sent.map(item => item.message);
    return { chat: final.map(message => message.toWire()), itemize, canUseTools, canPerformToolCalls: resolvedCanPerformToolCalls };
}

/**
 * @param {any[]} oldestFirst
 * @param {Section[]} placed
 * @returns {{ role: string, message?: any, content?: string, invocations?: any[], reasoning?: string }[]}
 */
function workingRoles(oldestFirst, placed) {
    const k = oldestFirst.length;

    const slots = Array.from({ length: k + 1 }, () => []);
    const sorted = placed.slice().sort((a, b) => (b.at?.fromEnd ?? 0) - (a.at?.fromEnd ?? 0) || (a.order ?? 0) - (b.order ?? 0));
    for (const section of sorted) slots[Math.min(Math.max(k - (section.at?.fromEnd ?? 0), 0), k)].push({ role: (section.role), content: 'x' });
    const out = [];
    for (let i = 0; i <= k; i++) {
        out.push(...slots[i]);
        if (i < k) out.push({ role: oldestFirst[i].role, message: oldestFirst[i], content: oldestFirst[i].content, invocations: oldestFirst[i].invocations, reasoning: oldestFirst[i].reasoning });
    }
    return out;
}

/**
 * @param {any} message
 * @param {number} promptIdx
 * @param {{ role: string, content?: string, invocations?: any[], reasoning?: string }[]} working
 * @param {number} lastUserIdx
 * @param {string} toolReasoningMode
 * @returns {any[]}
 */
function toolInvocations(message, promptIdx, working, lastUserIdx, toolReasoningMode) {
    const eligible = toolReasoningMode !== TOOL_REASONING_MODES.DISABLED && promptIdx > lastUserIdx;
    let previous = '';
    if (eligible) {
        const hasText = (/** @type {any} */ c) => c?.role === 'assistant' && !Array.isArray(c.invocations) && typeof c.content === 'string' && c.content.trim().length > 0;
        if (toolReasoningMode === TOOL_REASONING_MODES.ACTIVE_CHAIN) {
            for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                const candidate = working[idx];
                if (candidate?.role === 'tool') continue;
                if (candidate?.role === 'assistant' && Array.isArray(candidate.invocations)) continue;
                if (hasText(candidate)) previous = String(candidate.reasoning ?? '');
                break;
            }
        } else if (toolReasoningMode === TOOL_REASONING_MODES.SINCE_LAST_USER) {
            for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                const candidate = working[idx];
                if (!hasText(candidate)) continue;
                const reasoning = String(candidate.reasoning ?? '');
                if (reasoning) { previous = reasoning; break; }
            }
        }
    }
    return message.invocations.map((/** @type {any} */ invocation) => {
        const clone = structuredClone(invocation);
        if (!eligible) delete clone.reasoning;
        else if (previous && !clone.reasoning) clone.reasoning = previous;
        return clone;
    });
}

/**
 * @param {Message} message
 * @param {Record<string, any>} data
 * @param {object} options
 */
async function inlineMedia(message, data, { imageInlining, videoInlining, audioInlining, imageQuality, chatCompletionSource, directories }) {
    if (data.image) {
        await message.addImage(data.image, { quality: imageQuality, chatCompletionSource, directories });
        return;
    }
    if (!Array.isArray(data.media) || !data.media.length) return;
    const inline = async (/** @type {any} */ media) => {
        if (!media || !media.url) return;
        const mediaType = media.type || 'image';
        if (imageInlining && mediaType === 'image') await message.addImage(media.url, { quality: imageQuality, chatCompletionSource, directories });
        if (videoInlining && mediaType === 'video') await message.addVideo(media.url, { quality: imageQuality, directories });
        if (audioInlining && mediaType === 'audio') await message.addAudio(media.url, { directories });
    };
    if (data.mediaDisplay === 'list') for (const media of data.media) await inline(media);
    if (data.mediaDisplay === 'gallery') await inline(data.media[data.mediaIndex]);
}

/**
 * @param {{ spec: import('./model.js').ChatSpec, message: Message }[]} sent
 * @returns {Omit<ChatPromptItemization, 'total' | 'left_out'>}
 */
function itemizedParts(sent) {
    /** @type {[import('../prompt-itemization.js').PromptPartName, number][]} */
    const counted = [];
    let messagesCount = 0;
    const blocks = new Set();
    for (const { spec, message } of sent) {
        const part = /** @type {import('../prompt-itemization.js').PromptPartName} */ (spec.section.part ?? 'other_prompts');
        counted.push([part, message.getTokens()]);
        if (part === 'chat_history' && message.role !== 'tool' && !message.tool_calls) messagesCount++;
        const block = /^example:(\d+):\d+$/.exec(spec.section.id);
        if (block) blocks.add(block[1]);
    }
    return { messages_count: messagesCount, examples_count: blocks.size, parts: promptParts(counted) };
}

/**
 * @param {{ spec: import('./model.js').ChatSpec, message: Message }[]} sent
 * @param {import('./chat-message.js').TokenHandler} tokenHandler
 * @returns {Promise<Message[]>}
 */
async function squash(sent, tokenHandler) {
    const out = [];

    /** @type {{ message: Message, squashes: boolean } | null} */
    let last = null;
    for (const { spec, message } of sent) {
        if (message.role === 'system' && !message.content) continue;
        const squashes = spec.section.squash !== false && message.role === 'system' && !message.name;
        if (squashes && last?.squashes) {
            last.message.content += '\n' + message.content;
            last.message.tokens = await tokenHandler.countAsync({ role: last.message.role, content: last.message.content });
            continue;
        }
        const copy = Object.assign(Object.create(Object.getPrototypeOf(message)), message);
        out.push(copy);
        last = { message: copy, squashes };
    }
    return out;
}
