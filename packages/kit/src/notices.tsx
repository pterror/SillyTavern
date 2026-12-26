import { For, createEffect, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { whenLeftAlone } from './left-alone.ts';
import { Status } from './status.tsx';
import type { StatusTone } from './api.ts';

export type NoticeProps = {
    readonly tone: StatusTone;
    readonly text: Text;
    readonly action?: { label: Text; onPress: () => PromiseLike<unknown> | void } | undefined;
    /** How long it is shown, unless it is in use; null: until it is closed. */
    readonly forMs: number | null;
    readonly onClose: () => void;
};

/** `place`: a side and an edge, as `top_center` (the setting `theme/toastr_position`). */
export type NoticesProps = { readonly notices: readonly NoticeProps[]; readonly place: string };

const isModal = (element: EventTarget | null) =>
    element instanceof HTMLElement &&
    (element instanceof HTMLDialogElement ? element.matches(':modal') : element.ariaModal === 'true');

function Notice(props: NoticeProps): JSX.Element {
    let drawn: HTMLElement | undefined;
    onSettled(() => {
        if (props.forMs === null) return;
        return whenLeftAlone(drawn!, props.forMs, () => props.onClose());
    });
    return (
        <div ref={(element: HTMLElement) => (drawn = element)} data-part="notice" data-tone={props.tone}>
            <Status tone={props.tone} text={props.text} action={props.action} />
            <Button label={text`Close`} icon="close" iconOnly onPress={() => props.onClose()} />
        </div>
    );
}

/** What the app says over whatever is on the screen: a manual popover, open while there is anything to say. */
export function Notices(props: NoticesProps): JSX.Element {
    let area: HTMLElement | undefined;
    // What was opened last is on top, so it is opened again over what came since. That would take the focus out of it.
    const raise = () => {
        if (area === undefined || area.contains(document.activeElement)) return;
        if (area.matches(':popover-open')) area.hidePopover();
        if (props.notices.length > 0) area.showPopover();
    };
    createEffect(() => props.notices, raise);
    onSettled(() => {
        const onToggle = (event: Event) => {
            if ('newState' in event && event.newState === 'open' && isModal(event.target)) raise();
        };
        document.addEventListener('toggle', onToggle, true);
        return () => document.removeEventListener('toggle', onToggle, true);
    });
    return (
        <section
            ref={(element: HTMLElement) => (area = element)}
            data-kit="notices"
            data-place={props.place}
            popover="manual"
        >
            <For each={props.notices}>{(notice) => <Notice {...notice} />}</For>
        </section>
    );
}
