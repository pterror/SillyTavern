import { For, Show, createSignal, onSettled } from 'solid-js';
import { SAMPLER_NAMES, VIEW, samplerSelectOf } from '../protocol.ts';
import type { SettingsView } from '../protocol.ts';
import { Portal } from '@solidjs/web';
import { useUi } from '@st/page/context';
import { PlaceFields } from './place.tsx';

function useView() {
    const { client } = useUi();
    return client.view<SettingsView>(VIEW);
}

function Info(props: { tip: string; i18n?: string | undefined; class?: string }) {
    const { t } = useUi();
    return <div class={props.class ?? 'fa-solid fa-circle-info opacity50p'} title={t(props.tip, props.i18n)} />;
}

export function TgTop() {
    const { client, t } = useUi();
    const [selecting, setSelecting] = createSignal(false);
    return (
        <>
            <div class="flex-container justifyCenter">
                <small class="flex-container alignitemscenter">
                    <div
                        id="samplerResetButton"
                        class="menu_button whitespacenowrap"
                        onClick={() => void client.send('settings.neutralize', {})}
                    >
                        {t('Neutralize Samplers')}
                    </div>
                    <Info tip="Set all samplers to their neutral/disabled state." />
                </small>
                <small class="flex-container alignitemscenter">
                    <div
                        id="samplerSelectButton"
                        class="menu_button whitespacenowrap"
                        onClick={() => setSelecting(true)}
                    >
                        {t('Sampler Select')}
                    </div>
                    <Info tip="Customize displayed samplers or add custom samplers." />
                </small>
            </div>
            <Show when={selecting()}>
                {/* On the body: the panel may be in a closed drawer, and a dialog under a hidden element isn't drawn. */}
                <Portal>
                    <SamplerSelectDialog onClose={() => setSelecting(false)} />
                </Portal>
            </Show>
            <PlaceFields place="tgTop" variant="tg" />
        </>
    );
}

function SamplerSelectDialog(props: { onClose: () => void }) {
    const { client, t } = useUi();
    const view = useView();
    const select = () => {
        const current = view();
        return current ? samplerSelectOf(current) : { manual: false, visible: [] };
    };
    const toggle = (name: string, on: boolean) => {
        const selectedSamplers = select().visible.filter((each) => each !== name);
        void client.send('settings.samplers', { visible: on ? [...selectedSamplers, name] : selectedSamplers });
    };
    return (
        <dialog
            ref={(element: HTMLDialogElement) => onSettled(() => element.showModal())}
            id="sampler_view_list"
            class="popup wide_dialogue_popup large_dialogue_popup"
            onCancel={(event) => {
                event.preventDefault();
                props.onClose();
            }}
        >
            <div class="popup-body">
                <div class="popup-content flex-container flexFlowColumn">
                    <div class="title_restorable flexFlowColumn alignItemsBaseline">
                        <div class="flex-container justifySpaceBetween alignItemsBaseline wide100p">
                            <h3>{t('Sampler Select')}</h3>
                            <div class="flex-container alignItemsBaseline">
                                <div
                                    id="resetSelectedSamplers"
                                    class="menu_button menu_button_icon"
                                    title={t('Reset custom sampler selection')}
                                    onClick={() => void client.send('settings.samplers.reset', {})}
                                >
                                    <i class="fa-solid fa-recycle" />
                                    <span>{t('Reset')}</span>
                                </div>
                                <div
                                    id="prioritizeManuallySelectedSamplers"
                                    class={['menu_button menu_button_icon', { toggleEnabled: select().manual }]}
                                    title={t('Prioritize showing samplers manually selected from this popup.')}
                                    onClick={() => void client.send('settings.samplers', { manual: !select().manual })}
                                >
                                    <i class="fa-solid fa-lock" />
                                    <span>{t('Prioritize')}</span>
                                </div>
                                <div
                                    class="margin5 fa-solid fa-exclamation-circle"
                                    title={t(
                                        'Toggle on to force the samplers selected in this menu to be shown when switching to the current API Type (API Connections Panel). By default, SillyTavern automatically selects samplers used or needed by the selected API Type.',
                                    )}
                                />
                            </div>
                        </div>
                        <small>{t('Choose which samplers are shown.')}</small>
                    </div>
                    <hr />
                    <div id="apiSamplersList" class="flex-container flexNoGap">
                        <For each={SAMPLER_NAMES}>
                            {(name) => (
                                <label class="sampler_view_list_item wide50p flex-container">
                                    <input
                                        type="checkbox"
                                        name={`${name}_checkbox`}
                                        checked={select().visible.includes(name)}
                                        onChange={(event) => toggle(name, event.currentTarget.checked)}
                                    />
                                    <small class="sampler_name">{name}</small>
                                </label>
                            )}
                        </For>
                    </div>
                </div>
                <div class="popup-controls">
                    <div class="popup-button-ok menu_button" onClick={() => props.onClose()}>
                        {t('Close')}
                    </div>
                </div>
            </div>
        </dialog>
    );
}

export function TgSamplers() {
    return <PlaceFields place="tgSamplers" variant="tg" />;
}

export function TgCfg() {
    return <PlaceFields place="tgCfg" variant="tg" />;
}
