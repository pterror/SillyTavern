import { For, Show } from 'solid-js';
import { DialogSurface } from '@st/page/dialog';
import { useUi } from '@st/page/context';

export type PromptMessages = {
    id: string;
    prefix: string;
    messages: { role: string; content: string; tokens: number }[];
};
export function PromptInspect(props: { view: PromptMessages; close: () => void }) {
    const { t } = useUi();
    return (
        <DialogSurface title={t('Inspect')} wide large scroll okLabel={t('Close')} onAnswer={props.close}>
            <div id={`${props.view.prefix}prompt_manager_popup_inspect`}>
                <h3>{t('Prompt List')}</h3>
                <p>{t('The list of prompts associated with this marker.')}</p>
                <Show
                    when={props.view.messages.length > 0}
                    fallback={<p>{t('This marker does not contain any prompts.')}</p>}
                >
                    <For each={props.view.messages}>
                        {(message) => (
                            <details class="st-prompt-message">
                                <summary>
                                    {t('Name:')} {props.view.id}, {t('Role:')} {message.role}, {t('Tokens:')}{' '}
                                    {message.tokens}
                                </summary>
                                <pre style={{ 'white-space': 'pre-wrap', 'word-break': 'break-word' }}>
                                    {message.content}
                                </pre>
                            </details>
                        )}
                    </For>
                </Show>
            </div>
        </DialogSurface>
    );
}
