import { For, Show, createSignal, flush, onCleanup } from 'solid-js';
import { DialogSurface } from '@st/page/dialog';
import { TextBox, createTextBox } from '@st/page/text-box';
import type { TextBoxPorts } from '@st/page/text-box';
import { Select } from '@st/page/select';
import { useUi } from '@st/page/context';

export type PromptDraft = {
    name: string;
    role: string;
    content: string;
    injection_position: 'relative' | 'absolute';
    injection_depth: number;
    injection_order: number;
    injection_trigger: string[];
    forbid_overrides: boolean;
};
export type PromptEditView = {
    id: string;
    prefix: string;
    draft: PromptDraft;
    reset: PromptDraft | null;
    source: string | null;
    marker: boolean;
    overridable: boolean;
};
export type PromptEditPorts = {
    text: TextBoxPorts;
    save: (draft: PromptDraft) => Promise<boolean>;
    close: () => void;
    closed?: () => void;
};
export function createPromptEditor(view: PromptEditView) {
    const [draft, setDraft] = createSignal({ ...view.draft, injection_trigger: [...view.draft.injection_trigger] });
    const text = createTextBox(view.draft.content);
    let loaded = view.draft.content;
    return {
        draft,
        setDraft,
        text,
        read: (): PromptDraft => ({
            ...draft(),
            content: text.read(),
            injection_trigger: [...draft().injection_trigger],
        }),
        syncContent(value: string) {
            if (text.read() !== loaded) return;
            loaded = value;
            text.show(value);
        },
    };
}
export function PromptEditor(props: {
    view: PromptEditView;
    state: ReturnType<typeof createPromptEditor>;
    old: PromptEditPorts;
}) {
    const { t } = useUi();
    const [busy, setBusy] = createSignal(false),
        [error, setError] = createSignal(false),
        [version, setVersion] = createSignal(0);
    const id = (part: string) => `${props.view.prefix}prompt_manager_popup_entry_form_${part}`;
    const draft = props.state.draft;
    const set = <K extends keyof PromptDraft>(key: K, value: PromptDraft[K]) =>
        props.state.setDraft((current) => ({ ...current, [key]: value }));
    let alive = true;
    // Closing the dialog disposes this editor; `alive` keeps a pending save from touching a later one.
    onCleanup(() => {
        alive = false;
    });
    const save = async () => {
        if (busy()) return;
        setBusy(true);
        setError(false);
        try {
            if (await props.old.save(props.state.read())) {
                if (alive) props.old.close();
            } else if (alive) setError(true);
        } catch {
            if (alive) setError(true);
        } finally {
            if (alive) setBusy(false);
        }
    };
    const reset = () => {
        if (busy() || props.view.reset === null) return;
        const next = props.view.reset;
        flush(() => props.state.setDraft({ ...next, injection_trigger: [...next.injection_trigger] }));
        props.state.text.show(next.content);
        setVersion((value) => value + 1);
    };
    const triggers = ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet'];
    return (
        <DialogSurface
            title={t('Edit Prompt')}
            wide
            large
            scroll
            confirm
            okLabel={t('Save')}
            cancelLabel={t('Cancel')}
            onAnswer={(confirmed) => {
                if (confirmed) void save();
                else props.old.close();
            }}
            actions={props.view.reset === null ? [] : [{ label: t('Reset'), run: reset }]}
        >
            <div id={`${props.view.prefix}prompt_manager_popup_edit`} class="st-prompt-editor">
                <label for={id('name')}>{t('Name')}</label>
                <input
                    id={id('name')}
                    class="text_pole"
                    value={draft().name}
                    disabled={busy()}
                    onInput={(event) => set('name', event.currentTarget.value)}
                />
                <label id={id('role-label')}>{t('Role')}</label>
                <Select
                    id={id('role')}
                    labelledBy={id('role-label')}
                    label={t('Role')}
                    value={draft().role}
                    disabled={busy()}
                    options={[
                        { value: 'system', label: t('System') },
                        { value: 'user', label: t('User') },
                        { value: 'assistant', label: t('AI Assistant') },
                    ]}
                    onChange={(value) => {
                        set('role', value);
                    }}
                />
                <fieldset disabled={busy()}>
                    <legend>{t('Triggers')}</legend>
                    <div class="flex-container gap10px">
                        <For each={triggers}>
                            {(trigger) => (
                                <label class="checkbox_label">
                                    <input
                                        type="checkbox"
                                        checked={draft().injection_trigger.includes(trigger)}
                                        onChange={(event) =>
                                            set(
                                                'injection_trigger',
                                                event.currentTarget.checked
                                                    ? [...draft().injection_trigger, trigger]
                                                    : draft().injection_trigger.filter((value) => value !== trigger),
                                            )
                                        }
                                    />
                                    {t(trigger[0]!.toUpperCase() + trigger.slice(1))}
                                </label>
                            )}
                        </For>
                    </div>
                </fieldset>
                <Show when={draft().injection_trigger.length === 0}>
                    <p class="text_muted">{t('All types (default)')}</p>
                </Show>
                <label id={id('injection_position-label')}>{t('Position')}</label>
                <Select
                    id={id('injection_position')}
                    labelledBy={id('injection_position-label')}
                    label={t('Position')}
                    value={draft().injection_position}
                    disabled={busy()}
                    options={[
                        { value: 'relative', label: t('Relative') },
                        { value: 'absolute', label: t('In-chat') },
                    ]}
                    onChange={(value) => {
                        set('injection_position', value === 'absolute' ? 'absolute' : 'relative');
                    }}
                />
                <Show when={draft().injection_position === 'absolute'}>
                    <div class="flex-container gap10px">
                        <For each={['injection_depth', 'injection_order'] as const}>
                            {(key) => (
                                <label>
                                    {t(key === 'injection_depth' ? 'Depth' : 'Order')}
                                    <input
                                        id={id(key)}
                                        type="number"
                                        class="text_pole"
                                        min="0"
                                        max="9999"
                                        value={draft()[key]}
                                        disabled={busy()}
                                        onInput={(event) =>
                                            set(key, Math.min(9999, Math.max(0, Number(event.currentTarget.value))))
                                        }
                                    />
                                </label>
                            )}
                        </For>
                    </div>
                </Show>
                <Show when={props.view.overridable}>
                    <label class="checkbox_label">
                        <input
                            id={id('forbid_overrides')}
                            type="checkbox"
                            checked={draft().forbid_overrides}
                            disabled={busy()}
                            onChange={(event) => set('forbid_overrides', event.currentTarget.checked)}
                        />
                        {t('Forbid Overrides')}
                    </label>
                </Show>
                <Show when={props.view.source}>
                    {(source) => (
                        <p>
                            {t('Source:')} {source()}
                        </p>
                    )}
                </Show>
                <label>{t('Prompt')}</label>
                <Show when={props.view.marker}>
                    <p class="text_muted">
                        {t('The content of this prompt is pulled from elsewhere and cannot be edited here.')}
                    </p>
                </Show>
                <Show when={!props.view.marker && !busy()} fallback={<pre>{props.state.text.text()}</pre>}>
                    <For each={[version()]}>
                        {() => (
                            <div id={id('prompt')} class="text_box">
                                <TextBox
                                    state={props.state.text}
                                    placeholder={t('The prompt to be sent.')}
                                    old={props.old.text}
                                />
                            </div>
                        )}
                    </For>
                </Show>
                <Show when={busy()}>
                    <p role="status">{t('Saving...')}</p>
                </Show>
                <Show when={error()}>
                    <p role="alert">{t('The prompt could not be saved.')}</p>
                </Show>
            </div>
        </DialogSurface>
    );
}
