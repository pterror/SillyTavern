// Presets' surfaces for old code, on the old JSX until the drawers go: the prompt manager's editor and inspector, the
// preset list's access for old code, and the browser's store of recently used presets the composition root keeps.
export { PromptEditor, createPromptEditor } from './PromptEditor.tsx';
export type { PromptDraft, PromptEditView, PromptEditPorts } from './PromptEditor.tsx';
export { PromptInspect } from './PromptInspect.tsx';
export type { PromptMessages } from './PromptInspect.tsx';
export { presetsCompat } from './compat.ts';
export type { PresetsCompat } from './compat.ts';
export type { PresetsView, UpstreamKind } from '../protocol.ts';
export { localStorageOrNull, recentStore } from './recent.ts';
