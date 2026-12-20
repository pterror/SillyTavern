import { For, Show, createSignal } from 'solid-js';
import { DialogSurface } from '@st/page/dialog';
import { TextBox, createTextBox } from '@st/page/text-box';
import type { TextBoxPorts } from '@st/page/text-box';
import { ExpandedText } from '@st/page/expanded-text';
import { useUi } from '@st/page/context';

export type Overrides = { scenario: string; examples: string; system_prompt: string };
export type OverridePorts = (field: keyof Overrides, expanded: boolean) => TextBoxPorts;
const fields = [
    { key: 'scenario', label: 'Scenario', placeholder: 'Type Scenario here...', className: 'chat_scenario' },
    {
        key: 'examples',
        label: 'Examples of dialogue',
        placeholder: 'Type Example Messages here...',
        className: 'chat_examples',
    },
    {
        key: 'system_prompt',
        label: 'Main Prompt',
        placeholder: 'Type System Prompt here...',
        className: 'chat_system_prompt',
    },
] as const;

export function ChatOverrides(props: {
    initial: Overrides;
    group: boolean;
    ports: OverridePorts;
    answer: (value: Overrides | null) => void;
}) {
    const { t } = useUi();
    const states = {
        scenario: createTextBox(props.initial.scenario),
        examples: createTextBox(props.initial.examples),
        system_prompt: createTextBox(props.initial.system_prompt),
    };
    const [expanded, setExpanded] = createSignal<keyof Overrides | null>(null);
    const [remove, setRemove] = createSignal(false);
    const [version, setVersion] = createSignal(0);
    const answer = (confirmed: boolean) => {
        props.answer(
            confirmed
                ? {
                      scenario: states.scenario.read(),
                      examples: states.examples.read(),
                      system_prompt: states.system_prompt.read(),
                  }
                : null,
        );
    };
    return (
        <DialogSurface
            title={t('Chat Character Settings Override')}
            wide
            large
            confirm
            okLabel={t('OK')}
            cancelLabel={t('Cancel')}
            onAnswer={answer}
        >
            <div class="scenario_override flexFlowColumn flex-container justifyLeft">
                <div class="title_restorable alignItemsBaseline">
                    <h3>{t('Chat Character Settings Override')}</h3>
                    <button
                        type="button"
                        class="menu_button menu_button_icon remove_scenario_override danger-button"
                        aria-label={t('Remove')}
                        onClick={() => setRemove(true)}
                    >
                        <i class="fa-solid fa-trash-can" />
                        {t('Remove')}
                    </button>
                </div>
                <div>
                    <strong>{t('Unique to this chat.')}</strong>{' '}
                    {t(
                        props.group
                            ? 'All group members will use the following values instead of what is specified in their character cards.'
                            : 'The following values will be used instead of the value set in the character card.',
                    )}{' '}
                    {t(
                        'Checkpoints inherit the overrides from their parent, and can be changed individually after that.',
                    )}
                </div>
                <hr />
                <For each={[version()]}>
                    {() => (
                        <For each={fields}>
                            {(field) => (
                                <section aria-label={t(field.label)} class="wide100p">
                                    <h4 class="flex-container alignItemsBaseline">
                                        <span>{t(field.label)}</span>
                                        <Show when={field.key === 'system_prompt'}>
                                            <small>
                                                <i class="fa-solid fa-user-cog" /> <b>{t('Prefer Char. Prompt')}</b>{' '}
                                                {t('MUST be enabled!')}
                                            </small>
                                        </Show>
                                        <button
                                            type="button"
                                            class="fa-solid fa-maximize right_menu_button"
                                            title={t('Expand the editor')}
                                            aria-label={t('Expand the editor')}
                                            onClick={() => setExpanded(field.key)}
                                        />
                                    </h4>
                                    <div class={`${field.className} text_box`}>
                                        <TextBox
                                            state={states[field.key]}
                                            placeholder={t(field.placeholder)}
                                            old={props.ports(field.key, false)}
                                        />
                                    </div>
                                </section>
                            )}
                        </For>
                    )}
                </For>
            </div>
            <Show when={expanded()}>
                {(field) => (
                    <DialogSurface
                        title={t('Expand the editor')}
                        wide
                        large
                        okLabel={t('Restore')}
                        onAnswer={() => setExpanded(null)}
                    >
                        <ExpandedText
                            state={states[field()]}
                            old={props.ports(field(), true)}
                            close={() => setExpanded(null)}
                        />
                    </DialogSurface>
                )}
            </Show>
            <Show when={remove()}>
                <DialogSurface
                    title={t('Are you sure you want to remove all overrides?')}
                    confirm
                    okLabel={t('OK')}
                    cancelLabel={t('Cancel')}
                    onAnswer={(confirmed) => {
                        setRemove(false);
                        if (!confirmed) return;
                        setExpanded(null);
                        for (const state of Object.values(states)) state.show('');
                        setVersion((value) => value + 1);
                    }}
                >
                    <p>{t('This action cannot be undone.')}</p>
                </DialogSurface>
            </Show>
        </DialogSurface>
    );
}
