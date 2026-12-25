import { getBiasStrings, formatMessageHistoryItem, lastPromptLineParts } from '../prompt-line-formatting.js';
import { buildCoreChat, finalizeCoreChatMessage } from '../core-chat-build.js';
import { createReasoningFoldState, foldReasoningIntoMessage, isReasoningLimitReached } from '../reasoning-fold.js';
import { getGuidanceScale, adjustMaxContextForCfg } from '../cfg-prompt-resolve.js';
import { activateWorldInfoEntries } from '../world-info/activation.js';
import { buildActivationRecord } from '../world-info/activation-record.js';
import { bucketActivatedEntries } from '../world-info/result-bucketing.js';
import { appendFileAttachments } from '../file-attachment-inline.js';
import { notesInPrompt } from '../notes.js';
import { substituteNames, baseChatReplace } from '../name-substitution.js';
import { withOriginal } from '../../public/scripts/name-macros.js';
import { filledChat } from '../message-scope.js';
import { createTextCompletionParameters } from '../text-completion-parameters.js';
import { formatInstructModeExampleBlocks } from '../instruct-mode-examples.js';
import { formatInstructModeStoryString, force_output_sequence, writesPlainLines, storyStringEndsLine } from '../instruct-template-format.js';
import { inject_ids, persona_description_defaults, persona_description_positions } from '../../public/scripts/constants.js';
import { promptParts, samplerConfigOf } from '../prompt-itemization.js';
import { exampleBlocks } from '../example-blocks.js';
import { reasoningOf } from '../../public/scripts/reasoning-block.js';
import { collectSections, findNode, fitBudget, place, provide, renderText, withoutOutletReferences } from './model.js';
import { extension_prompt_roles, extension_prompt_types, placeEntry, positionedEntries, roleName } from './injections.js';
import { storyPromptsInOrder } from '../../public/scripts/story-prompts.js';
import { missingStoryPlaces } from '@st/settings/story-places';
import './providers.js';

const GENERATION_TYPE_TRIGGERS = ['normal', 'continue', 'impersonate', 'swipe', 'regenerate'];
const FORMAT_TOKEN = '\u0000\ufffc\u0000\ufffd';

const DEPTH_ROLE_ORDER = { [extension_prompt_roles.ASSISTANT]: 0, [extension_prompt_roles.USER]: 1, [extension_prompt_roles.SYSTEM]: 2 };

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
 * @property {boolean} [preferCharacterPrompt]
 * @property {boolean} [preferCharacterJailbreak]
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
 * @property {import('../../public/scripts/story-prompts.js').StoryPrompt[]} [prompts] Context template entries.
 * @property {import('../../public/scripts/story-prompts.js').StoryPromptOrderEntry[]} [promptOrder]
 * @property {'in_prompt' | 'in_chat'} [storyStringPosition]
 * @property {number} [storyStringDepth]
 * @property {number} [storyStringRole]
 * @property {boolean} [sysPromptEnabled]
 * @property {string} [sysPromptContent]
 * @property {number} [personaDescriptionPosition]
 * @property {number} [personaDescriptionDepth]
 * @property {number} [personaDescriptionRole]
 * @property {boolean} [stripExamples]
 * @property {import('../instruct-template-format.js').InstructSettings} [instructPreset]
 * @property {object} [contextSettings]
 * @property {string} [instructUserAlignmentMessage]
 * @property {boolean} [instructWrap]
 * @property {boolean} [pinExamples]
 * @property {string} [sysPromptPostHistory]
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
 * Story string `compose`: substitutes names, strips leading newlines, appends '\n' when `storyStringEndsLine` and not
 * `in_chat`, then wraps in the instruct story string sequences.
 * @param {object} options
 * @returns {(args: import('./model.js').ComposeArgs) => string}
 */
function storyStringText({ position, instructPreset, contextSettings, name1, name2, macroContext }) {
    return ({ inner }) => {
        let output = substituteNames(inner, { ...macroContext, name1, name2 });
        output = output.replace(/^\n+/, '');
        if (output.length > 0 && !output.endsWith('\n') && position !== 'in_chat' && storyStringEndsLine(instructPreset)) output += '\n';
        return formatInstructModeStoryString(output, instructPreset, { ...contextSettings, name1, name2, macroContext });
    };
}

/**
 * Sections for context template entries under the story string. A marker entry holds its section between `prefix`
 * and `suffix`. `when.empty` names a marker identifier and is rewritten to that marker's section id.
 * @param {import('../../public/scripts/story-prompts.js').StoryPrompt[]} list
 * @param {string} parent
 * @param {Record<string, Section | undefined>} marked by marker identifier
 * @returns {Section[]}
 */
function storyEntries(list, parent, marked) {
    const sectionOf = (/** @type {string} */ identifier) => marked[identifier]?.id ?? `story:none:${identifier}`;
    /** @type {(condition: import('./model.js').Condition) => import('./model.js').Condition} */
    const resolved = condition => {
        if ('empty' in condition) return { empty: sectionOf(condition.empty) };
        if ('not' in condition) return { not: resolved(condition.not) };
        if ('all' in condition) return { all: condition.all.map(resolved) };
        if ('any' in condition) return { any: condition.any.map(resolved) };
        return condition;
    };
    return list.flatMap((prompt, order) => {
        const id = `story:${prompt.identifier}`;
        const when = prompt.when ? resolved(prompt.when) : undefined;
        if (!prompt.marker) return [{ id, parent, order, text: prompt.content ?? '', when }];
        const field = marked[prompt.identifier];
        return [
            { id, parent, order, text: prompt.prefix ?? '', when },
            ...(field ? [{ ...field, parent: id, at: /** @type {const} */ ({ last: true }), order: 0 }] : []),
            { id: `${id}:suffix`, parent: id, at: { last: true }, order: 1, text: prompt.suffix ?? '' },
        ];
    });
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
        directories, avatar, speaker, fields, depthPromptsOfPresent = [], entryFilterContext = trigger => ({ trigger }), preferCharacterPrompt = false, preferCharacterJailbreak = false,
        personaDescription, chat, sentMessage = null, textareaText = '', userPromptBias = '',
        forceName2Override = false, skipWorldInfoAndNote = false,
        reasoningAddToPrompts = false, reasoningMaxAdditions = 999999, reasoningPrefix = '', reasoningSeparator = '', reasoningSuffix = '',
        tokenPadding = 0, countTokens, countPromptTokens = countTokens, encodeTokens, encodeTokensByType, novelTokenizerType, amountGen = 0, requestTokenProbabilities = false,
        chatGuidanceScale, groupchatIndividualChars = false, charaCfg, globalCfg, promptCombine = [], promptSeparator, promptInsertionDepth = 1, chatMetadataPrompts = {},
        worldInfoCandidates = [], worldInfoGlobals,
        worldInfoRandom = Math.random, timedEffects, textsOf,
        notes = {}, noteSettings = {}, hasCharacterOrGroup = false,
        prompts = [], promptOrder = [], storyStringPosition = 'in_prompt', storyStringDepth = 1, storyStringRole = 0,
        sysPromptEnabled = false, sysPromptContent = '', personaDescriptionPosition = 0, stripExamples = false,
        personaDescriptionDepth = persona_description_defaults.depth, personaDescriptionRole = persona_description_defaults.role,
        instructPreset = {}, contextSettings = {}, instructUserAlignmentMessage,
        instructWrap = false, pinExamples = false,
        sysPromptPostHistory = '',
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
    const mesExamples = formattedExampleBlocks.join('');
    // Matches upstream: with instruct off, each raw example block starts with `example_separator`.
    const separatorHeading = contextSettings.example_separator ? `${substituteNames(contextSettings.example_separator, macroContext)}\n` : '';
    const rawExamples = writesPlainLines(instructPreset)
        ? rawExampleBlocks.map(block => separatorHeading + block.replace(/^<START>\n/, '')).join('')
        : rawExampleBlocks.join('');

    let system = '';
    if (mainApi !== 'openai' && sysPromptEnabled) {
        system = preferCharacterPrompt && fields.system
            ? withOriginal(substituteNames(fields.system, macroContext), sysPromptContent ?? '')
            : baseChatReplace(sysPromptContent, macroContext);
        system = substituteNames(system, macroContext);
    }

    const storyStringAtDepth = storyStringPosition === 'in_chat';
    const storyStringId = storyStringAtDepth ? `inject:${inject_ids.STORY_STRING}` : 'story-string';

    const storyString = {
        id: storyStringId, part: 'story_string',
        compose: storyStringText({ position: storyStringPosition, instructPreset, contextSettings, name1, name2, macroContext }),
    };

    const entries = positionedEntries({
        injections, authorsNote, anBefore: lore.anBefore, anAfter: lore.anAfter,
        personaDescription, personaDescriptionPosition, personaDescriptionDepth, personaDescriptionRole,
        worldInfoDepth: lore.worldInfoDepth,
        storyStringAtDepth: storyStringAtDepth ? storyString : null, storyStringDepth, storyStringRole,
        depthPromptsOfPresent,
        characterDepthPrompt: hasCharacterOrGroup ? { text: fields.charDepthPrompt || '', depth: fields.charDepthPromptDepth, role: fields.charDepthPromptRole } : null,
        substitute,
    });

    /** @type {Section[]} */
    const sections = [];
    const card = await provide('card', fields);
    const persona = personaDescriptionPosition == persona_description_positions.IN_PROMPT ? await provide('persona', { description: fields.persona }) : [];
    if (!storyStringAtDepth) sections.push({ ...storyString, order: 0 });
    const fieldSection = (/** @type {string} */ id) => [...card, ...persona].find(field => field.id === id);
    /** @type {Record<string, Section | undefined>} */
    const marked = {
        system_prompt: { id: 'system', text: system, part: 'system_prompt' },
        world_info_before: { id: 'lore-before', join: '\n', part: 'world_info' },
        world_info_after: { id: 'lore-after', join: '\n', part: 'world_info' },
        char_description: fieldSection('card:description'),
        char_personality: fieldSection('card:personality'),
        scenario: fieldSection('card:scenario'),
        persona_description: fieldSection('persona'),
        extension_prompts_before: { id: 'anchor-before', join: '\n', skipEmpty: true, trimEach: true, trim: 'both', part: 'extensions' },
        extension_prompts_after: { id: 'anchor-after', join: '\n', skipEmpty: true, trimEach: true, trim: 'both', part: 'extensions' },
        chat_examples: { id: 'story:examples', text: mesExamples },
        chat_examples_raw: { id: 'story:examples:raw', text: rawExamples },
    };
    sections.push(...storyEntries(storyPromptsInOrder(prompts, promptOrder), storyStringId, marked));
    const withoutPlace = missingStoryPlaces(prompts, promptOrder).flatMap(place => marked[place] ?? []);
    lore.worldInfoBeforeEntries.forEach((text, i) => sections.push({ id: `lore:before:${i}`, parent: 'lore-before', order: i, text, part: 'world_info' }));
    lore.worldInfoAfterEntries.forEach((text, i) => sections.push({ id: `lore:after:${i}`, parent: 'lore-after', order: i, text, part: 'world_info' }));
    for (const [name, texts] of Object.entries(lore.outletEntries)) {
        texts.forEach((text, i) => sections.push({ id: `lore:outlet:${name}:${i}`, parent: `outlet:${name}`, order: i, text, part: 'world_info' }));
    }

    sections.push({
        id: 'examples', order: 1, provider: 'examples', budget: 'trim', trimFrom: 'end', priority: pinExamples ? -1 : 1, part: 'examples',
    });
    if (mainApi === 'novel') sections.push({ id: 'preamble', order: 2, text: substituteNames(naiPreamble, macroContext) + '\n', part: 'chat_start' });
    if (chatStart) sections.push({ id: 'chat-start', order: 3, text: substituteNames(chatStart + '\n', macroContext), part: 'chat_start' });
    sections.push({ id: 'history', order: 4, provider: 'history', budget: 'trim', trimFrom: 'start', priority: 0 });

    /** @type {Map<string, Section>} */
    const wrappers = new Map();
    for (const entry of entries) {
        if (entry.position === extension_prompt_types.BEFORE_PROMPT) sections.push(...placeEntry(entry, 'anchor-before'));
        else if (entry.position === extension_prompt_types.IN_PROMPT) sections.push(...placeEntry(entry, 'anchor-after'));
        else if (entry.position === extension_prompt_types.IN_CHAT && Number.isFinite(entry.depth)) {
            const id = `depth:${entry.depth}:${entry.role}`;
            if (!wrappers.has(id)) {
                const bumped = isContinue && entry.depth === 0;
                wrappers.set(id, {
                    id, parent: 'history', at: { fromEnd: bumped ? 1 : entry.depth },
                    order: (bumped ? 10 : 0) + (DEPTH_ROLE_ORDER[entry.role] ?? 2),
                    role: roleName(entry.role), name: entry.role === extension_prompt_roles.USER ? name1 : entry.role === extension_prompt_roles.ASSISTANT ? name2 : '',
                    join: '\n', skipEmpty: true, trimEach: true, trim: 'start', part: 'injections',
                });
            }
            sections.push(...placeEntry(entry, id));
        }
    }
    sections.push(...wrappers.values());

    const jailbreak = sysPromptEnabled
        ? (preferCharacterJailbreak && fields.jailbreak
            ? withOriginal(substituteNames(fields.jailbreak, macroContext), sysPromptPostHistory ?? '')
            : baseChatReplace(sysPromptPostHistory))
        : '';
    const historyItems = coreChat.length + wrappers.size + (jailbreak ? 1 : 0);
    const continuedShifted = isContinue && historyItems > 1;
    if (jailbreak) {
        sections.push({
            id: 'after-history', parent: 'history', at: isContinue ? { fromEnd: 1 } : { last: true }, order: 100,
            role: 'user', name: '', text: jailbreak, part: 'post_history',
        });
    }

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
            id: `reply-start:${i}`, parent: 'history', at: lastLineAt, order: 200 + i, text: part.text, part: 'chat_history',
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
    const historyState = { format: 'text', items: coreChat, speaker, continued: isContinue };
    const examplesState = { format: 'text', blocks: stripExamples ? [] : formattedExampleBlocks };
    let collected = await collectSections(sections, { type }, { history: historyState, examples: examplesState });
    if (addUserAlignment && !firstChatItemIsUser(collected)) {
        const alignment = formatMessageHistoryItem(
            { name: name1, mes: substituteNames(instructUserAlignmentMessage, macroContext), is_user: true },
            force_output_sequence.FIRST, { severalPresent, name1, name2, instructPreset, macroContext },
        );
        collected = [...collected, { id: 'alignment', parent: 'history', at: { first: true }, text: alignment, part: 'injections' }];
    }

    const { root, unplaced, byId } = place(collected);
    const leftOut = leftOutParts([...withoutPlace, ...unplaced.flatMap(({ id }) => byId.get(id) ?? [])]);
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
        pieces: rendered.pieces, sectionTexts: rendered.rendered, jailbreak, promptBias, finish,
        continuedShifted, storyStringId, leftOut,
    }, { countTokens, countPromptTokens });

    return {
        combinedPrompt, generate_data, itemize, droppedEntries, activations, timedEffects: effectsAfter,
        messageBias, promptBias, isUserPromptBias, characterCardFields: fields,
        thisMaxContext, negativePrompt, positivePrompt,
        worldInfoBefore: lore.worldInfoBefore, worldInfoAfter: lore.worldInfoAfter, worldInfoExamples: lore.worldInfoExamples,
        worldInfoDepth: lore.worldInfoDepth, anBefore: lore.anBefore, anAfter: lore.anAfter, outletEntries: lore.outletEntries,
        authorsNote, system, jailbreak, stoppingStrings, bannedTokens, bannedStrings, logitBias,
        excluded,
    };
}

/**
 * @param {Section[]} sections those the prompt has no place for
 * @returns {import('../prompt-itemization.js').LeftOutPart[]} those with text, counted by part
 */
function leftOutParts(sections) {
    /** @type {Map<import('../prompt-itemization.js').PromptPartName, number>} */
    const counts = new Map();
    for (const { part, text } of sections) {
        if (typeof text !== 'string' || text.trim() === '') continue;
        const name = /** @type {import('../prompt-itemization.js').PromptPartName} */ (part ?? 'other_prompts');
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([part, count]) => ({ part, count }));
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
    const story = parts.sectionTexts.get(parts.storyStringId) ?? '';
    const storyInPrompt = pieces.some(p => p.section.id === parts.storyStringId);

    const storyMembers = [
        ['system_prompt', parts.sectionTexts.get('system')], ['world_info', parts.sectionTexts.get('lore-before')],
        ['description', parts.sectionTexts.get('card:description')], ['personality', parts.sectionTexts.get('card:personality')],
        ['scenario', parts.sectionTexts.get('card:scenario')], ['world_info', parts.sectionTexts.get('lore-after')],
        ['persona', parts.sectionTexts.get('persona')], ['extensions', parts.sectionTexts.get('anchor-before')],
        ['extensions', parts.sectionTexts.get('anchor-after')],
    ];
    const inStory = storyInPrompt ? storyMembers
        .map(([part, text]) => ({ part, text: text ?? '', at: text ? story.indexOf(text) : -1 }))
        .filter(member => member.at >= 0)
        .sort((x, y) => x.at - y.at) : [];

    const inHistory = pieces.filter(p => p.container === 'history');
    const injected = inHistory.filter(p => p.section.part === 'injections' || p.section.id.startsWith('depth:'));
    const historyText = inHistory.filter(p => !injected.includes(p)).map(p => p.text).join('');
    const biasInHistory = pieces.some(p => p.section.id === 'bias');
    const examples = pieces.filter(p => p.section.part === 'examples' && p.section.id.startsWith('example:'));

    const [total, storyTokens, memberTokens, exampleTokens, historyTokens, injections, postHistoryTokens, bias] = await Promise.all([
        parts.combinedPrompt ? countPromptTokens(parts.combinedPrompt) : 0,
        storyInPrompt ? count(story) : 0,
        Promise.all(inStory.map(member => count(member.text))),
        count(examples.map(p => p.text).join('')),
        count(historyText),
        count(injected.map(p => p.text).join('')),
        count(parts.jailbreak),
        count(parts.promptBias),
    ]);
    const membersTotal = memberTokens.reduce((a, b) => a + b, 0);
    const messages = inHistory.filter(p => p.section.id.startsWith('message:')).length - (parts.continuedShifted ? 1 : 0);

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
            ['story_string', Math.max(0, storyTokens - membersTotal)],
            ...inStory.map((member, i) => ([member.part, memberTokens[i]])),
            ['examples', exampleTokens],
            ['chat_history', Math.max(0, historyTokens - (parts.jailbreak && pieces.some(p => p.section.id === 'after-history') ? postHistoryTokens : 0) - (biasInHistory ? bias : 0))],
            ['injections', injections],
            ['post_history', pieces.some(p => p.section.id === 'after-history') ? postHistoryTokens : 0],
            ['bias', biasInHistory ? bias : 0],
        ])),
        ...(parts.leftOut.length > 0 ? { left_out: parts.leftOut } : {}),
    };
}
