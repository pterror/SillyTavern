import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { VIEW } from '../protocol.ts';
import type { SettingsView } from '../protocol.ts';
import { useUi } from '@st/page/context';
import { useField } from './fields.tsx';
import { PlaceFields } from './place.tsx';
import type { Extras } from './place.tsx';

export type Support = { functionCalling: boolean; image: boolean; video: boolean; audio: boolean };

function useSource() {
    const { client } = useUi();
    const view = client.view<SettingsView>(VIEW);
    return () => view()?.api.source ?? '';
}

function ForSources(props: { sources: string; except?: boolean; children: JSX.Element }) {
    const source = useSource();
    const listed = () => props.sources.split(',').includes(source());
    return <Show when={props.except === true ? !listed() : listed()}>{props.children}</Show>;
}

export function CcContext() {
    return <PlaceFields place="ccContext" variant="cc" />;
}

export function CcSamplers() {
    return <PlaceFields place="ccSamplers" variant="cc" />;
}

export function CcUtility() {
    return <PlaceFields place="ccUtility" variant="cc" />;
}

function SupportIcon(props: { id: string; supported: boolean; icon: string; sources?: string }) {
    const { t } = useUi();
    const icons = (
        <div id={props.id} data-cc-toggle={String(props.supported)}>
            <i class={`icon-supported fa-solid ${props.icon}`} title={t('Supported by the current model')} />
            <i class={`icon-unsupported fa-solid ${props.icon}`} title={t('Unsupported by the current model')} />
        </div>
    );
    return props.sources !== undefined ? <ForSources sources={props.sources}>{icons}</ForSources> : icons;
}

export function CcOptions(props: { support: () => Support }) {
    const { t } = useUi();
    const showThoughts = useField('openai_show_thoughts');
    const impersonation = useField('claude_assistant_impersonation');
    const functionCalling = useField('openai_function_calling');
    const mediaInlining = useField('openai_media_inlining');
    const warn = () => functionCalling.value() === true && impersonation.text() !== '';
    const extras: Extras = {
        'chat/function_calling': {
            after: () => (
                <Show when={functionCalling.value() === true}>
                    <SupportIcon
                        id="openai_function_calling_supported"
                        supported={props.support().functionCalling}
                        icon="fa-circle-check"
                    />
                </Show>
            ),
        },
        'chat/tool_reasoning_mode': {
            disabled: () => showThoughts.value() !== true,
            after: () => (
                <Show when={showThoughts.value() !== true}>
                    <div id="openrouter_interleaved_thinking_disabled_hint" class="toggle-description justifyLeft">
                        <em>{t('Enable "Request model reasoning" to use Interleaved Thinking.')}</em>
                    </div>
                </Show>
            ),
        },
        'chat/media_inlining': {
            after: () => (
                <Show when={mediaInlining.value() === true}>
                    <div class="flex-container">
                        <SupportIcon
                            id="openai_image_inlining_supported"
                            supported={props.support().image}
                            icon="fa-image"
                        />
                        <SupportIcon
                            id="openai_video_inlining_supported"
                            supported={props.support().video}
                            icon="fa-film"
                            sources="makersuite,vertexai,openrouter,zai"
                        />
                        <SupportIcon
                            id="openai_audio_inlining_supported"
                            supported={props.support().audio}
                            icon="fa-music"
                            sources="makersuite,vertexai,openrouter,openai,custom"
                        />
                    </div>
                </Show>
            ),
        },
        'chat/assistant_impersonation': {
            after: () => (
                <Show when={warn()}>
                    <div id="claude_function_prefill_warning">
                        <i class="fa-solid fa-circle-info" />
                        <span>
                            {t("Prefills won't work when function calling is enabled and any tools are registered.")}
                        </span>
                    </div>
                </Show>
            ),
        },
    };
    return <PlaceFields place="ccOptions" variant="cc" extras={extras} />;
}
