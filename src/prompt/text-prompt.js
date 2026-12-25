import { getBiasStrings, formatMessageHistoryItem, lastPromptLineParts } from '../prompt-line-formatting.js';
import { buildCoreChat, finalizeCoreChatMessage } from '../core-chat-build.js';
import { createReasoningFoldState, foldReasoningIntoMessage, isReasoningLimitReached } from '../reasoning-fold.js';
import { getGuidanceScale, adjustMaxContextForCfg } from '../cfg-prompt-resolve.js';
import { activateWorldInfoEntries } from '../world-info/activation.js';
import { buildActivationRecord } from '../world-info/activation-record.js';
import { bucketActivatedEntries } from '../world-info/result-bucketing.js';
import { appendFileAttachments } from '../file-attachment-inline.js';
import { notesInPrompt } from '../notes.js';
import { substituteNames } from '../name-substitution.js';
import { filledChat } from '../message-scope.js';
import { createTextCompletionParameters } from '../text-completion-parameters.js';
import { formatInstructModeExampleBlocks } from '../instruct-mode-examples.js';
import { formatInstructModeStoryString, force_output_sequence, storyStringEndsLine } from '../instruct-template-format.js';
import { persona_description_defaults, persona_description_positions } from '../../public/scripts/constants.js';
import { promptParts, samplerConfigOf } from '../prompt-itemization.js';
import { exampleBlocks } from '../example-blocks.js';
import { reasoningOf } from '../../public/scripts/reasoning-block.js';
import { collectSections, findNode, fitBudget, place, renderText, withoutOutletReferences } from './model.js';
import { positionedEntries } from './injections.js';
import { leftOutParts, sectionsOfLayout } from './layout.js';
import './providers.js';

const GENERATION_TYPE_TRIGGERS = ['normal', 'continue', 'impersonate', 'swipe', 'regenerate'];
const FORMAT_TOKEN = '\u0000\ufffc\u0000\ufffd';

/** `order` among what follows the messages: the layout's sections, then the start of the reply. */
const AFTER_MESSAGES = 1e8;
const REPLY_START = 2e8;
const OPENING_BLOCK = 'opening';

/** @typedef {import('./model.js').Section} Section */

/**
 * @typedef {object} TextCompletionPromptInput
 * @property {string} [type]
 * @property {boolean} [isImpersonate]
 * @property {boolean} [isContinue]
 * @property {boolean} [isSwipe]
 * @property {boolean} [severalPresent]
 * @property {boolean} [isDryRun]
 * @property {boolean} [canUseTools]
 * @property {string} [quiet_prompt]
 * @property {boolean} [quietToLoud]
 * @property {string} [quietName]
 * @property {string} [generationTrigger]
 * @property {string} [name1]
 * @property {string} [name2]
 * @property {import('../users.js').UserDirectoryList} directories
 * @property {string} [avatar]
 * @property {string} [speaker] id of the character replying; with several present, only their own reasoning is added
 * @property {import('../character-card-fields.js').CharacterCardFields} fields
 * @property {import('../character-card-fields.js').DepthPrompt[]} [depthPromptsOfPresent]
 * @property {(trigger: string) => { trigger: string, characterFilename?: string, characterTags?: string[] }} [entryFilterContext]
 * @property {string} [personaDescription]
 * @property {string|null} [resolvedNodeId]
 * @property {object[]} chat
 * @property {object|null} [sentMessage]
 * @property {Readonly<Record<string, { name?: unknown }>>} [macroPersonas] by id, as `personaNames` gives them; resolves
 *   `{{user}}` per message
 * @property {string} [ownName2] `{{char}}` in user messages; defaults to `name2`
 * @property {string} [textareaText]
 * @property {string} [userPromptBias]
 * @property {boolean} [forceName2Override] Prefix the reply line with `name2` regardless of the instruct template.
 * @property {boolean} [skipWorldInfoAndNote] Omit world info entries and the author's note.
 * @property {boolean} [reasoningAddToPrompts]
 * @property {number} [reasoningMaxAdditions]
 * @property {string} [reasoningPrefix]
 * @property {string} [reasoningSeparator]
 * @property {string} [reasoningSuffix]
 * @property {number} thisMaxContext
 * @property {number} [maxContext]
 * @property {number} [tokenPadding]
 * @property {(text: string) => Promise<number>} countTokens
 * @property {(text: string) => Promise<number>} [countPromptTokens]
 * @property {(text: string) => number[] | null | Promise<number[] | null>} encodeTokens
 * @property {(tokenizerType: string, text: string) => number[] | Promise<number[]>} [encodeTokensByType]
 * @property {string} [novelTokenizerType]
 * @property {number} [amountGen]
 * @property {boolean} [requestTokenProbabilities]
 * @property {number} [chatGuidanceScale]
 * @property {boolean} [groupchatIndividualChars]
 * @property {import('../cfg-prompt-resolve.js').CfgSettings} [charaCfg]
 * @property {import('../cfg-prompt-resolve.js').CfgSettings} [globalCfg]
 * @property {number[]} [promptCombine]
 * @property {string} [promptSeparator]
 * @property {number} [promptInsertionDepth]
 * @property {import('../cfg-prompt-resolve.js').ChatMetadataCfgPrompts} [chatMetadataPrompts]
 * @property {import('../world-info/activation.js').WIEntry[]} [worldInfoCandidates]
 * @property {import('../../public/scripts/world-info-globals.js').WorldInfoGlobals} worldInfoGlobals
 * @property {() => number} [worldInfoRandom]
 * @property {import('../world-info/timed-effects.js').TimedEffects} [timedEffects] what the point the prompt is for holds
 * @property {(entries: any[]) => Promise<string[]>} [textsOf] `candidateTexts`
 * @property {Record<string, Partial<import('../notes.js').Note>>} [notes] from `notesHeld`
 * @property {import('../notes.js').DefaultNote} [noteSettings]
 * @property {boolean} [hasCharacterOrGroup]
 * @property {readonly import('@st/settings/prompt-layout').LayoutSection[]} layout
 * @property {{ enabled?: boolean, content?: string, post_history?: string }} [sysprompt]
 * @property {number} [personaDescriptionPosition]
 * @property {number} [personaDescriptionDepth]
 * @property {number} [personaDescriptionRole]
 * @property {boolean} [stripExamples]
 * @property {import('../instruct-template-format.js').InstructSettings} [instructPreset]
 * @property {object} [contextSettings]
 * @property {string} [instructUserAlignmentMessage]
 * @property {boolean} [instructWrap]
 * @property {boolean} [pinExamples]
 * @property {string} mainApi
 * @property {string} [naiPreamble]
 * @property {string} [chatStart]
 * @property {boolean} [namesAsStopStrings]
 * @property {boolean} [singleLine]
 * @property {string} [customStoppingStringsRaw]
 * @property {boolean} [customStoppingStringsMacro]
 * @property {string[]} [ephemeralStoppingStrings]
 * @property {string[]} [presentNames]
 * @property {string} [bannedTokensRaw]
 * @property {string} [globalBannedTokensRaw]
 * @property {boolean} [sendBannedTokens]
 * @property {import('../token-bans-and-bias.js').LogitBiasEntry[]} [logitBiasEntries]
 * @property {object} settings
 * @property {string|null} [presetNames] itemization `preset`, from `presetNamesOf`
 * @property {string} [model]
 * @property {import('../kobold-generation-data.js').KoboldGenerationFlags} [koboldFlags]
 * @property {boolean} [isHorde]
 * @property {string} [apiServer]
 * @property {number} [novelDataTier]
 * @property {number[]} [presetOrder]
 */

/**
 * @param {string} text
 * @returns {string}
 */
function stripCarriageReturns(text) {
    return text.replace(/\r/gm, '');
}

/**
 * `compose` of the block that opens the prompt: without leading newlines, ending its line where the template does
 * (`storyStringEndsLine`), within the template's sequences for it.
 * @param {object} options
 * @returns {(args: import('./model.js').ComposeArgs) => string}
 */
function openingBlockText({ instructPreset, name1, name2, macroContext }) {
    return ({ inner }) => {
        let output = substituteNames(inner, { ...macroContext, name1, name2 }).replace(/^\n+/, '');
        if (output.length > 0 && !output.endsWith('\n') && storyStringEndsLine(instructPreset)) output += '\n';
        return formatInstructModeStoryString(output, instructPreset, { name1, name2, macroContext });
    };
}

/**
 * NovelAI expects instructions wrapped in `{ }`.
 * @param {string} text
 * @param {boolean} braced
 * @returns {string}
 */
function novelInstruction(text, braced) {
    if (!braced) return text;
    const stripped = text.replace(/[[\]]/g, '').trim();
    return stripped.includes('{ ') ? stripped : `{ ${stripped} }`;
}

export async function buildTextCompletionPrompt(input) {
    const {
        type, isImpersonate = false, isContinue = false, isSwipe = false, severalPresent = false, isDryRun = false,
        canUseTools = false, quiet_prompt: quietPromptAsGiven, quietToLoud = false, quietName,
        generationTrigger = GENERATION_TYPE_TRIGGERS.includes(type) ? type : 'normal',
        name1 = '', name2 = '',
        directories, avatar, speaker, fields, depthPromptsOfPresent = [], entryFilterContext = trigger => ({ trigger }),
        personaDescription, chat, sentMessage = null, textareaText = '', userPromptBias = '',
        forceName2Override = false, skipWorldInfoAndNote = false,
        reasoningAddToPrompts = false, reasoningMaxAdditions = 999999, reasoningPrefix = '', reasoningSeparator = '', reasoningSuffix = '',
        tokenPadding = 0, countTokens, countPromptTokens = countTokens, encodeTokens, encodeTokensByType, novelTokenizerType, amountGen = 0, requestTokenProbabilities = false,
        chatGuidanceScale, groupchatIndividualChars = false, charaCfg, globalCfg, promptCombine = [], promptSeparator, promptInsertionDepth = 1, chatMetadataPrompts = {},
        worldInfoCandidates = [], worldInfoGlobals,
        worldInfoRandom = Math.random, timedEffects, textsOf,
        notes = {}, noteSettings = {}, hasCharacterOrGroup = false,
        layout, sysprompt, personaDescriptionPosition = 0, stripExamples = false,
        personaDescriptionDepth = persona_description_defaults.depth, personaDescriptionRole = persona_description_defaults.role,
        instructPreset = {}, contextSettings = {}, instructUserAlignmentMessage,
        instructWrap = false, pinExamples = false,
        mainApi, naiPreamble = '', chatStart = '',
        namesAsStopStrings = false, singleLine = false, customStoppingStringsRaw, customStoppingStringsMacro = false,
        ephemeralStoppingStrings = [], presentNames = [],
        bannedTokensRaw = '', globalBannedTokensRaw = '', sendBannedTokens = false, logitBiasEntries = [],
        settings = {}, presetNames = null, model,
        koboldFlags = {}, isHorde = false, apiServer, novelDataTier, presetOrder,
        macroPersonas = {}, ownName2,
    } = input;

    if (typeof countTokens !== 'function') throw new Error('buildTextCompletionPrompt: countTokens is required');
    if (typeof encodeTokens !== 'function') throw new Error('buildTextCompletionPrompt: encodeTokens is required');
    if (mainApi === 'novel' && typeof encodeTokensByType !== 'function') throw new Error('buildTextCompletionPrompt: encodeTokensByType is required for novel');
    if (mainApi === 'novel' && typeof novelTokenizerType !== 'string') throw new Error('buildTextCompletionPrompt: novelTokenizerType is required for novel');

    /** @type {import('../name-substitution.js').NameContext} */
    const macroContext = { name1, name2, severalPresent, presentNames };
    const { messageBias, promptBias, isUserPromptBias } = getBiasStrings({ textareaText, type, chat, userPromptBias, macroContext });

    const substitute = (/** @type {string} */ text) => substituteNames(text, macroContext);
    const quiet_prompt = quietPromptAsGiven ? novelInstruction(substitute(quietPromptAsGiven), mainApi === 'novel' && !quietToLoud) : quietPromptAsGiven;

    let coreChat = buildCoreChat(chat, { canUseTools, isSwipe });
    const filled = new Map(filledChat(coreChat, macroContext, macroPersonas, ownName2 ?? name2).map((message, i) => [coreChat[i], message.mes]));
    const scannedMessages = coreChat.map(m => ({ nodeId: m === sentMessage ? null : (m.node_id ?? ''), text: m.mes ?? '' })).reverse();
    coreChat = await Promise.all(coreChat.map(async (chatItem, index) => {
        const message = filled.get(chatItem) ?? chatItem.mes;
        const resolvedMessage = await appendFileAttachments(chatItem.extra, message, { directories });
        return finalizeCoreChatMessage(chatItem, index, resolvedMessage);
    }));

    let reasoningState = createReasoningFoldState();
    const reasoningConfig = { addToPrompts: reasoningAddToPrompts, maxAdditions: reasoningMaxAdditions, reasoningPrefix, reasoningSeparator, reasoningSuffix, macroContext };
    for (let i = coreChat.length - 1; i >= 0; i--) {
        const isPrefix = isContinue && i === coreChat.length - 1;
        if (!severalPresent || coreChat[i].speaker === speaker) {
            const reasoning = reasoningOf(coreChat[i].extra);
            const duration = coreChat[i].extra?.reasoning_duration ?? null;
            const { content, state } = foldReasoningIntoMessage(reasoningState, coreChat[i].mes, reasoning, isPrefix, duration, reasoningConfig);
            reasoningState = state;
            coreChat[i] = { ...coreChat[i], mes: content };
        }
        if (isReasoningLimitReached(reasoningState, { addToPrompts: reasoningAddToPrompts, maxAdditions: reasoningMaxAdditions })) break;
    }

    const cfgGuidanceScale = getGuidanceScale({ chatGuidanceScale, groupchatIndividualChars, severalPresent, charaCfg, globalCfg });
    const { thisMaxContext, negativePrompt, positivePrompt } = await adjustMaxContextForCfg({
        cfgGuidanceScale, thisMaxContext: input.thisMaxContext, countTokens,
        chatMetadataPrompts, charaCfg, globalCfg, promptCombine, promptSeparator, promptInsertionDepth, macroContext,
    });

    const { authorsNote: dueNote, injections, scanned } = notesInPrompt(notes, { defaults: noteSettings, chat, avatar });
    const authorsNote = skipWorldInfoAndNote || !hasCharacterOrGroup ? null : dueNote;

    const chatForWI = coreChat.map(x => worldInfoGlobals.world_info_include_names ? `${x.name}: ${x.mes}` : x.mes).reverse();
    const globalScanData = {
        personaDescription: withoutOutletReferences(fields.persona),
        characterDescription: withoutOutletReferences(fields.description),
        characterPersonality: withoutOutletReferences(fields.personality),
        characterDepthPrompt: withoutOutletReferences(fields.charDepthPrompt),
        scenario: withoutOutletReferences(fields.scenario),
        creatorNotes: withoutOutletReferences(fields.creatorNotes),
        trigger: generationTrigger,
    };
    const scanInjects = [
        ['quiet', quiet_prompt],
        ...scanned.map(text => ['note', text]),
    ].filter(([, text]) => Boolean(text));
    const { activatedEntries, trace, timedEffects: effectsAfter } = await activateWorldInfoEntries(skipWorldInfoAndNote ? [] : worldInfoCandidates, chatForWI, {
        maxContext: thisMaxContext, globals: worldInfoGlobals,
        globalScanData, macroContext, countTokens, random: worldInfoRandom, timedEffects, textsOf, isDryRun,
        entryFilterContext: entryFilterContext(generationTrigger), additionalScanInjects: scanInjects.map(([, text]) => text),
    });
    const activations = isDryRun ? null : buildActivationRecord(trace, {
        messages: scannedMessages,
        injects: scanInjects.map(([label]) => label),
    });
    const lore = bucketActivatedEntries(activatedEntries);

    const rawExampleBlocks = exampleBlocks(fields.mesExamples, lore.worldInfoExamples, {
        macroContext,
    });
    const formattedExampleBlocks = formatInstructModeExampleBlocks(rawExampleBlocks, name1, name2, { instructPreset, contextSettings, severalPresent, macroContext }).map(block => block.join(''));
    const entries = positionedEntries({
        injections, authorsNote, anBefore: lore.anBefore, anAfter: lore.anAfter,
        personaDescription, personaDescriptionPosition, personaDescriptionDepth, personaDescriptionRole,
        worldInfoDepth: lore.worldInfoDepth,
        depthPromptsOfPresent,
        characterDepthPrompt: hasCharacterOrGroup ? { text: fields.charDepthPrompt || '', depth: fields.charDepthPromptDepth, role: fields.charDepthPromptRole } : null,
        substitute,
    });

    const sentExampleBlocks = stripExamples ? [] : formattedExampleBlocks;
    const { placed, inChat, leftOut } = sectionsOfLayout(layout, {
        // The last message is continued, so nothing goes after it.
        type, substitute, fromEnd: depth => (isContinue ? Math.max(depth, 1) : depth),
        content: {
            sysprompt, cardSystemPrompt: fields.system, cardPostHistory: fields.jailbreak,
            charDescription: fields.description, charPersonality: fields.personality, scenario: fields.scenario,
            personaDescription: personaDescriptionPosition == persona_description_positions.IN_PROMPT ? fields.persona : '',
            worldInfoBefore: lore.worldInfoBeforeEntries, worldInfoAfter: lore.worldInfoAfterEntries, entries,
            messageCount: coreChat.length, exampleCount: sentExampleBlocks.length,
        },
    });
    const speakerOf = (/** @type {Section['role']} */ role) => (role === 'user' ? name1 : role === 'assistant' ? name2 : '');

    /** @type {Section[]} */
    const sections = inChat.map(section => (section.role && section.parent === 'history' ? { ...section, name: speakerOf(section.role) } : section));
    /** @type {Map<string, Section[]>} what each block holds, by its id */
    const blocks = new Map();
    /**
     * Adds sections of one level: adjacent system ones as one block, examples and what somebody says on their own.
     * @param {import('./layout.js').Placed[]} list
     * @param {string} name
     * @param {(order: number) => Partial<Section>} at
     * @returns {number} how many were added at that level
     */
    const addPlaced = (list, name, at) => {
        /** @type {{ id: string, members: Section[] } | null} */
        let block = null;
        let count = 0;
        for (const each of list) {
            if (each.kind === 'history' || (each.kind === 'examples' && sentExampleBlocks.length === 0)) continue;
            if (each.kind === 'examples') {
                block = null;
                sections.push({ id: 'examples', provider: 'examples', budget: 'trim', trimFrom: 'end', priority: pinExamples ? -1 : 1, part: 'examples', ...at(count++) });
                continue;
            }
            const [root, ...rest] = each.sections;
            if (root.role !== 'system') {
                block = null;
                sections.push({ ...root, name: speakerOf(root.role), ...at(count++) }, ...rest);
                continue;
            }
            if (!block) {
                const opens = blocks.size === 0 && name === 'before';
                block = { id: opens ? OPENING_BLOCK : `${name}:${count}`, members: [] };
                blocks.set(block.id, block.members);
                sections.push({
                    id: block.id, join: '\n', skipEmpty: true, ...at(count++),
                    ...(opens
                        ? { part: 'story_string', compose: openingBlockText({ instructPreset, name1, name2, macroContext }) }
                        : { role: 'system', name: '' }),
                });
            }
            sections.push({ ...root, parent: block.id, order: block.members.length }, ...rest);
            block.members.push(root);
        }
        return count;
    };
    const historyAt = placed.findIndex(({ kind }) => kind === 'history');
    const hasHistory = historyAt !== -1;
    addPlaced(hasHistory ? placed.slice(0, historyAt) : placed, 'before', order => ({ order }));
    const afterCount = hasHistory
        ? addPlaced(placed.slice(historyAt + 1), 'after', order => ({ parent: 'history', at: isContinue ? { fromEnd: 1 } : { last: true }, order: AFTER_MESSAGES + order }))
        : 0;
    for (const [name, texts] of Object.entries(lore.outletEntries)) {
        texts.forEach((text, i) => sections.push({ id: `lore:outlet:${name}:${i}`, parent: `outlet:${name}`, order: i, text, part: 'world_info' }));
    }

    if (mainApi === 'novel') sections.push({ id: 'preamble', order: placed.length, text: substituteNames(naiPreamble, macroContext) + '\n', part: 'chat_start' });
    if (chatStart && hasHistory) sections.push({ id: 'chat-start', order: placed.length + 1, text: substituteNames(chatStart + '\n', macroContext), part: 'chat_start' });
    sections.push({ id: 'history', order: placed.length + 2, provider: 'history', budget: 'trim', trimFrom: 'start', priority: 0 });

    const historyMessages = hasHistory ? coreChat : [];
    const continuedShifted = isContinue && historyMessages.length + inChat.filter(section => section.parent === 'history').length + afterCount > 1;

    // Force the reply name even when the template omits it: for a non-user {{bias}} and for NovelAI.
    const forceName = Boolean((promptBias && !isUserPromptBias) || mainApi === 'novel' || forceName2Override);
    const lastLine = lastPromptLineParts({
        quiet_prompt, name1, name2, quietToLoud, type, quietName, isImpersonate, promptBias, forceName,
        isContinue, severalPresent, instructPreset, macroContext,
    });
    const trimNewline = type !== 'continue' && instructWrap && type !== 'quiet';
    const lastLineAt = /** @type {import('./model.js').Position} */ (continuedShifted ? { fromEnd: 1 } : { last: true });
    (lastLine.length ? lastLine : [{ text: '' }]).forEach((part, i) => {
        sections.push({
            id: `reply-start:${i}`, parent: 'history', at: lastLineAt, order: REPLY_START + i, text: part.text, part: 'chat_history',
            joins: { trimNewline: i === 0 && (trimNewline || Boolean(part.trimNewline)), breakBefore: part.breakBefore },
        });
    });

    if (positivePrompt?.value) {
        const depth = Number(positivePrompt.depth) + (continuedShifted ? 1 : 0);
        sections.push(Number(positivePrompt.depth) === 0
            ? { id: 'guidance', parent: 'history', at: { fromEndRendered: depth }, order: 0, text: positivePrompt.value, joins: { spaceBefore: true }, part: 'injections' }
            : { id: 'guidance', parent: 'history', at: { fromEndRendered: depth }, order: 0, text: `${positivePrompt.value}\n`, part: 'injections' });
    }
    const addUserAlignment = Boolean(instructUserAlignmentMessage);
    const historyState = { format: 'text', items: historyMessages, speaker, continued: isContinue };
    const examplesState = { format: 'text', blocks: sentExampleBlocks };
    let collected = await collectSections(sections, { type }, { history: historyState, examples: examplesState });
    if (addUserAlignment && !firstChatItemIsUser(collected)) {
        const alignment = formatMessageHistoryItem(
            { name: name1, mes: substituteNames(instructUserAlignmentMessage, macroContext), is_user: true },
            force_output_sequence.FIRST, { severalPresent, name1, name2, instructPreset, macroContext },
        );
        collected = [...collected, { id: 'alignment', parent: 'history', at: { first: true }, text: alignment, part: 'injections' }];
    }

    const { root, unplaced, byId } = place(collected);
    const left = leftOutParts([...leftOut, ...unplaced.flatMap(({ id }) => byId.get(id) ?? [])]);
    const formatContext = { severalPresent, name1, name2, instructPreset, macroContext };
    const formatMessage = (/** @type {Section} */ section, inner, variant) => {
        const item = {
            name: section.name, mes: inner, is_user: section.role === 'user', byAnother: section.data?.byAnother === true,
            extra: { type: section.role === 'system' ? 'narrator' : null, ignore: section.data?.ignore === true },
        };
        if (variant.continued) {
            const marked = { ...item, mes: inner.replaceAll(FORMAT_TOKEN, '') + FORMAT_TOKEN };
            const text = formatMessageHistoryItem(marked, force_output_sequence.LAST, formatContext);
            return text.includes(FORMAT_TOKEN) ? text.slice(0, text.lastIndexOf(FORMAT_TOKEN)) : text;
        }
        const force = variant.lastUser ? force_output_sequence.LAST : variant.first ? force_output_sequence.FIRST : false;
        return formatMessageHistoryItem(item, force, formatContext);
    };
    const finish = stripCarriageReturns;

    const { rendered, excluded } = await fitBudget(root, {
        budget: thisMaxContext - tokenPadding,
        render: async (excludedIds, unitOf) => renderText(root, { excluded: excludedIds, unitOf, formatMessage, lastUserVariant: !isImpersonate }),
        measure: async (full) => {
            const kept = full.pieces.filter(p => p.unit === null).map(p => p.text).join('');

            /** @type {Map<string, string>} */
            const unitTexts = new Map();
            for (const piece of full.pieces) if (piece.unit !== null) unitTexts.set(piece.unit, (unitTexts.get(piece.unit) ?? '') + piece.text);

            /** @type {Map<string, number>} */
            const units = new Map();
            for (const [unit, text] of unitTexts) units.set(unit, await countTokens(finish(text)));
            return {
                kept: await countPromptTokens(finish(kept)),
                units,
                describeKept: async () => {
                    /** @type {Map<string, string>} */
                    const bySection = new Map();
                    for (const piece of full.pieces) if (piece.unit === null) bySection.set(piece.section.id, (bySection.get(piece.section.id) ?? '') + piece.text);
                    return Promise.all([...bySection].map(async ([id, text]) => ({ id, tokens: await countTokens(finish(text)) })));
                },
            };
        },
    });

    const combinedPrompt = finish(rendered.text);

    const { generate_data, droppedEntries, stoppingStrings, bannedTokens, bannedStrings, logitBias } = await createTextCompletionParameters({
        mainApi, settings, model, amountGen, maxContext: input.maxContext ?? input.thisMaxContext, thisMaxContext: input.thisMaxContext,
        requestTokenProbabilities, apiServer, instructPreset, contextSettings,
        namesAsStopStrings, singleLine, customStoppingStringsRaw, customStoppingStringsMacro,
        bannedTokensRaw, globalBannedTokensRaw, sendBannedTokens, logitBiasEntries, textType: input.textType, connection: input.connection,
    }, {
        prompt: combinedPrompt, type, isImpersonate, isContinue, name1, name2, chat, severalPresent, presentNames, ephemeralStoppingStrings,
        cfgValues: { guidanceScale: cfgGuidanceScale, negativePrompt: negativePrompt?.value }, thisMaxContext, macroContext,
        encodeTokens, encodeTokensByType, novelTokenizerType, koboldFlags, isHorde, novelDataTier, presetOrder,
    });

    const itemize = () => itemizeTextPrompt({
        api: isHorde ? 'koboldhorde' : mainApi, presetNames, generate_data, combinedPrompt, thisMaxContext, tokenPadding,
        pieces: rendered.pieces, sectionTexts: rendered.rendered, blocks, promptBias, finish,
        continuedShifted, leftOut: left,
    }, { countTokens, countPromptTokens });

    return {
        combinedPrompt, generate_data, itemize, droppedEntries, activations, timedEffects: effectsAfter,
        messageBias, promptBias, isUserPromptBias, characterCardFields: fields,
        thisMaxContext, negativePrompt, positivePrompt,
        worldInfoBefore: lore.worldInfoBefore, worldInfoAfter: lore.worldInfoAfter, worldInfoExamples: lore.worldInfoExamples,
        worldInfoDepth: lore.worldInfoDepth, anBefore: lore.anBefore, anAfter: lore.anAfter, outletEntries: lore.outletEntries,
        authorsNote, stoppingStrings, bannedTokens, bannedStrings, logitBias,
        excluded,
    };
}

/**
 * @param {Section[]} sections
 * @returns {boolean}
 */
function firstChatItemIsUser(sections) {
    const { root } = place(sections);
    const history = findNode(root, 'history');
    const first = history?.items.find(item => typeof item === 'object' && item.section.role);
    return typeof first === 'object' && first.section.role === 'user';
}

/**
 * @param {object} parts
 * @param {{ countTokens: (text: string) => Promise<number>, countPromptTokens: (text: string) => Promise<number> }} counters
 * @returns {Promise<Omit<import('../prompt-itemization.js').PromptItemization, 'tokenizer'>>}
 */
async function itemizeTextPrompt(parts, { countTokens, countPromptTokens }) {
    const count = async (/** @type {string|undefined|null} */ text) => (text ? countTokens(parts.finish(text)) : 0);

    const pieces = parts.pieces;
    const examples = pieces.filter(p => p.section.part === 'examples' && p.section.id.startsWith('example:'));
    const biasInHistory = pieces.some(p => p.section.id === 'bias');
    /** @type {[import('../prompt-itemization.js').PromptPartName, number][]} */
    const placed = [];
    /** @type {typeof placed} */
    const afterMessages = [];
    /** @type {typeof pieces} */
    const injected = [];
    /** @type {typeof pieces} */
    const spoken = [];
    for (const piece of pieces) {
        const { id, part } = piece.section;
        const members = parts.blocks.get(id);
        const into = piece.container === 'history' ? afterMessages : placed;
        if (members) {
            const whole = await count(piece.text);
            const counted = await Promise.all(members.map(member => count(parts.sectionTexts.get(member.id))));
            into.push([part ?? members[0].part, Math.max(0, whole - counted.reduce((a, b) => a + b, 0))]);
            members.forEach((member, i) => into.push([(member.part), counted[i]]));
        } else if (id.startsWith('place:') || id.startsWith('note:') || part === 'chat_start') {
            into.push([part, await count(piece.text)]);
        } else if (piece.container === 'history') {
            (part === 'injections' ? injected : spoken).push(piece);
        }
    }

    const [total, exampleTokens, historyTokens, injections, bias] = await Promise.all([
        parts.combinedPrompt ? countPromptTokens(parts.combinedPrompt) : 0,
        count(examples.map(p => p.text).join('')),
        count(spoken.map(p => p.text).join('')),
        count(injected.map(p => p.text).join('')),
        count(parts.promptBias),
    ]);
    const messages = spoken.filter(p => p.section.id.startsWith('message:')).length - (parts.continuedShifted ? 1 : 0);

    return {
        api: parts.api,
        preset: parts.presetNames,
        sampler_config: samplerConfigOf(parts.generate_data, ['prompt', 'input']),
        max_context: parts.thisMaxContext,
        padding: parts.tokenPadding,
        rawPrompt: parts.combinedPrompt,
        messages_count: Math.max(0, messages),
        examples_count: examples.length,
        total,
        parts: promptParts(/** @type {[import('../prompt-itemization.js').PromptPartName, number][]} */ ([
            ...placed,
            ['examples', exampleTokens],
            ['chat_history', Math.max(0, historyTokens - (biasInHistory ? bias : 0))],
            ['injections', injections],
            ...afterMessages,
            ['bias', biasInHistory ? bias : 0],
        ])),
        ...(parts.leftOut.length > 0 ? { left_out: parts.leftOut } : {}),
    };
}
