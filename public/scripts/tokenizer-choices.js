import { OFFICIAL_TOKENIZERS } from './official-tokenizers.js';

// The `tokenizer` setting's choices, in the order offered.
export const TOKENIZER_CHOICES = Object.freeze([
    { value: 'best_match', label: 'Best match (recommended)' },
    { value: 'none', label: 'None / Estimated' },
    { value: 'gpt2', label: 'GPT-2' },
    { value: 'llama', label: 'Llama 1/2' },
    { value: 'llama3', label: 'Llama 3' },
    { value: 'gemma', label: 'Gemma / Gemini' },
    { value: 'jamba', label: 'Jamba' },
    { value: 'qwen2', label: 'Qwen2' },
    { value: 'command_r', label: 'Command-R' },
    { value: 'command_a', label: 'Command-A' },
    { value: 'nerd', label: 'NerdStash (NovelAI Clio)' },
    { value: 'nerd2', label: 'NerdStash v2 (NovelAI Kayra)' },
    { value: 'mistral', label: 'Mistral V1' },
    { value: 'nemo', label: 'Mistral Nemo' },
    { value: 'yi', label: 'Yi' },
    { value: 'claude', label: 'Claude 1/2' },
    { value: 'deepseek', label: 'DeepSeek V3' },
    ...OFFICIAL_TOKENIZERS.map(({ value, label }) => ({ value, label })),
    { value: 'api_current', label: 'API (WebUI / koboldcpp)' },
]);
