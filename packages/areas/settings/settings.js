import { place, setting, tagged } from './setting.js';

// Declarations owned by the settings area: its slider's level range and the places of the upstream drawers' panels.

export const SETTINGS_PANEL_RANGE = setting('settings_panel/range', { view: true, editsAt: 'first' });

const mode = (/** @type {'chat' | 'text'} */ name) => ({ key: 'mode', equals: name });
const nameIs = (/** @type {string} */ name) => ({ key: 'name', equals: name });
const anyTag = (/** @type {import('./settings-index.js').Tag[]} */ ...tags) => ({ or: tags.map(tagged) });
// Settings of NovelAI's and of KoboldAI's own API, which the text completion panels don't draw. text/rep_pen_slope
// is KoboldCpp's, which `backends` can't tell apart from KoboldAI's own API.
const ownApi = {
    and: [
        {
            or: [
                { key: 'backends', equals: ['novel'] },
                { key: 'backends', equals: ['kobold'] },
            ],
        },
        { not: nameIs('text/rep_pen_slope') },
    ],
};

// Panels of the AI response drawer, the drawer containing them, and the Lorebooks, Backgrounds and Personas pages.
// Each place's slider lists the levels with statements about its settings.
export const PANELS = [
    place('commonLengths', { and: [mode('text'), anyTag('length', 'streaming')] }),
    place('ccContext', { and: [mode('chat'), { or: [tagged('length'), nameIs('chat/n')] }] }),
    place('ccSamplers', { and: [mode('chat'), anyTag('streaming', 'sampling')] }),
    place('ccUtility', { and: [mode('chat'), { or: [tagged('utility-prompts'), nameIs('chat/seed')] }] }),
    place('ccOptions', {
        and: [
            mode('chat'),
            {
                or: [
                    { and: [tagged('response'), anyTag('request', 'tools', 'media', 'reasoning')] },
                    nameIs('chat/use_sysprompt'),
                    nameIs('chat/assistant_impersonation'),
                ],
            },
            { not: { or: [nameIs('chat/n'), nameIs('chat/seed')] } },
        ],
    }),
    place('tgTop', nameIs('text/n')),
    place('tgSamplers', {
        and: [
            mode('text'),
            { not: ownApi },
            anyTag('sampling', 'request', 'constraints', 'reasoning'),
            // text/logit_bias has its own editor.
            { not: { or: [nameIs('text/n'), nameIs('text/logit_bias')] } },
        ],
    }),
    place('tgCfg', { and: [mode('text'), tagged('guidance')] }),
];
export const AI_RESPONSE = place('aiResponse', { or: PANELS.map((panel) => panel.predicate) });
export const WORLD_INFO = place('worldInfo', anyTag('lorebook-scan', 'lorebook-budget', 'lorebook-recursion'));
export const BACKGROUNDS = place('backgrounds', tagged('backgrounds'));
export const PERSONAS = place('personas', tagged('personas'));
