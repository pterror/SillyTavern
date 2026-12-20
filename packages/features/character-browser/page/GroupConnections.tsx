import { Show } from 'solid-js';
import { useUi } from '@st/page/context';
import { Select } from '@st/page/select';
import type { GroupEditorPorts, GroupEditorView } from './GroupEditor.tsx';

export function GroupConnections(props: {
    view: () => GroupEditorView;
    worlds: () => string[];
    old: GroupEditorPorts;
    busy: () => boolean;
    run: (action: () => Promise<void>) => void;
}) {
    const { t } = useUi();
    return (
        <Show when={props.view().activeChat}>
            <div class="flex-container alignItemsCenter">
                <div class="flex1">
                    <label id="group-chat-lorebook-label">{t('Chat lorebook')}</label>
                    <Select
                        id="group-chat-lorebook"
                        labelledBy="group-chat-lorebook-label"
                        class="text_pole"
                        label={t('Chat lorebook')}
                        value={props.view().lore}
                        options={[
                            { value: '', label: t('None') },
                            ...[
                                ...new Set([
                                    ...props.worlds(),
                                    ...(props.view().lore === '' ? [] : [props.view().lore]),
                                ]),
                            ].map((name) => ({ value: name, label: name })),
                        ]}
                        disabled={props.busy()}
                        onChange={(value) => {
                            props.run(() => props.old.lore(value));
                        }}
                    />
                </div>
                <button
                    type="button"
                    class="menu_button fa-solid fa-passport"
                    aria-label={t('Open chat lorebook')}
                    title={t('Open chat lorebook')}
                    disabled={props.busy() || props.view().lore === ''}
                    onClick={() => props.run(() => props.old.action('openLore'))}
                />
            </div>
            <label id="group-media-preference-label">{t('External media')}</label>
            <Select
                id="group-media-preference"
                labelledBy="group-media-preference-label"
                class="text_pole"
                label={t('External media')}
                value={props.view().media}
                disabled={props.busy()}
                options={[
                    {
                        value: 'global',
                        label: t(
                            props.view().mediaGlobal
                                ? 'Use global setting (allowed)'
                                : 'Use global setting (forbidden)',
                        ),
                    },
                    { value: 'allow', label: t('Allow for this group') },
                    { value: 'forbid', label: t('Forbid for this group') },
                ]}
                onChange={(value) => {
                    if (value === 'global' || value === 'allow' || value === 'forbid')
                        props.run(() => props.old.media(value));
                }}
            />
        </Show>
    );
}
