import { Show } from 'solid-js';
import { useUi } from '@st/page/context';
import { TagChips } from '@st/page/tags';
import type { Controls, ControlPorts } from './controls.ts';

// The folders selected as tag filters, drawn beside the breadcrumbs on their one fixed line, so selecting or clearing one never moves
// the list. A group, not a landmark: the line's one landmark is the breadcrumbs. Removing a chip keeps the other selected folders.
export function FolderBreadcrumbs(props: { controls: Controls; ports: ControlPorts }) {
    const { t } = useUi();
    return (
        <Show when={props.controls.tags().folders.length > 0}>
            <div class="st-folder-filters" role="group" aria-label={t('Folder filters')} data-solid-tags="">
                <span class="st-folder-filters-chips">
                    <TagChips
                        view={{ tags: props.controls.tags().folders, skipped: 0 }}
                        actions={{
                            remove: props.ports.removeFolder,
                            activate() {},
                            expand() {},
                        }}
                    />
                </span>
                <button type="button" class="st-folder-filters-clear" onClick={() => props.ports.clearFolders()}>
                    {t('Clear')}
                </button>
            </div>
        </Show>
    );
}
