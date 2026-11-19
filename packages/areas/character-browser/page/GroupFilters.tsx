import { createSignal, createStore, flush, reconcile, onCleanup, onSettled } from 'solid-js';
import { preserveFocus } from '@st/page/element';
import { useUi } from '@st/page/context';
import { TagFilters } from './TagFilters.tsx';
import type { GroupFilterPorts, TagBarView } from './controls.ts';

export function createGroupFilters() {
    const [search, setSearch] = createSignal('');
    const [state, setState] = createStore<{ value: TagBarView }>({
        value: { tags: [], folders: [], visible: false, tail: null, expanded: false },
    });
    return {
        search,
        tags: () => state.value,
        showSearch: (text: string) => flush(() => setSearch(text)),
        showTags: (value: TagBarView) => {
            preserveFocus(() => flush(() => setState(reconcile({ value }, 'id'))));
        },
    };
}

export function GroupFilters(props: {
    kind: 'members' | 'candidates';
    controls: ReturnType<typeof createGroupFilters>;
    old: GroupFilterPorts;
}) {
    const { t } = useUi();
    let bar: HTMLDivElement | undefined;
    onSettled(() => {
        if (!bar) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) props.old.visible();
        });
        observer.observe(bar);
        onCleanup(() => observer.disconnect());
    });
    return (
        <>
            <input
                id={props.kind === 'members' ? 'rm_group_members_filter' : 'rm_group_filter'}
                type="search"
                class="text_pole margin0"
                aria-label={t(props.kind === 'members' ? 'Search group members' : 'Search characters to add')}
                placeholder={t('Search...')}
                value={props.controls.search()}
                onInput={(event) => props.old.search(event.currentTarget.value)}
            />
            <div class="rm_tag_controls">
                <div
                    class="tags rm_tag_filter"
                    ref={(element) => {
                        bar = element;
                    }}
                >
                    <TagFilters controls={props.controls} old={props.old} idPrefix={`group-${props.kind}-filter`} />
                </div>
            </div>
        </>
    );
}
