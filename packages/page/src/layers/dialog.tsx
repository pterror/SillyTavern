import { For, Show, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { render } from '@solidjs/web';
import { elementSetup } from '../element.ts';
import { CountSlot } from '../text-box.tsx';
import type { TextBoxPorts } from '../text-box.tsx';
import { askedByInput } from './tab-dialogs.ts';

export { parkTabDialogs } from './tab-dialogs.ts';
export type { TabDialogs } from './tab-dialogs.ts';

/** A composed native dialog; the caller owns its state and resolves its result when onAnswer runs. */
export function DialogSurface(props: {
    title: string;
    children: JSX.Element;
    onAnswer: (confirmed: boolean) => void;
    confirm?: boolean;
    okLabel?: string;
    cancelLabel?: string;
    wide?: boolean;
    large?: boolean;
    scroll?: boolean;
    actions?: readonly { label: string; run: () => void }[];
}) {
    let element: HTMLDialogElement | undefined;
    onSettled(() => {
        const origin = document.activeElement;
        element?.showModal();
        return () => {
            const active = document.activeElement;
            const restore = active === document.body || (active !== null && element?.contains(active) === true);
            element?.close();
            if (restore && origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true });
        };
    });
    return (
        <dialog
            class={[
                'popup',
                {
                    wide_dialogue_popup: props.wide === true,
                    large_dialogue_popup: props.large === true,
                    vertical_scrolling_dialogue_popup: props.scroll === true,
                },
            ]}
            aria-label={props.title}
            ref={(el) => {
                element = el;
            }}
            onCancel={(event) => {
                event.preventDefault();
                props.onAnswer(false);
            }}
        >
            <div class="popup-body">
                <div class="popup-content">{props.children}</div>
                <div class="popup-controls">
                    <button type="button" class="popup-button-ok menu_button" onClick={() => props.onAnswer(true)}>
                        {props.okLabel ?? 'OK'}
                    </button>
                    <For each={props.actions}>
                        {(action) => (
                            <button type="button" class="popup-button-custom menu_button" onClick={action.run}>
                                {action.label}
                            </button>
                        )}
                    </For>
                    <Show when={props.confirm === true}>
                        <button
                            type="button"
                            class="popup-button-cancel menu_button"
                            onClick={() => props.onAnswer(false)}
                        >
                            {props.cancelLabel ?? 'Cancel'}
                        </button>
                    </Show>
                </div>
            </div>
        </dialog>
    );
}

// `input`: a line, or with `editor` a text edited in the editor those ports give, answered as written.
// `pick`: one of `options`, as buttons, under what `body` draws; the answer is the option's id.
export type Question =
    | { kind: 'input'; message: string; value: string; editor?: TextBoxPorts }
    | {
          kind: 'pick';
          message: string;
          detail?: string;
          body?: () => JSX.Element;
          options: { id: string; label: string }[];
      }
    | {
          kind: 'confirm';
          message: string;
          detail?: string;
          numbers?: { id: string; label: string; value: number; min: number }[];
          checkbox?: { label: string; checked: boolean };
          body?: () => JSX.Element;
          canConfirm?: () => boolean;
      }
    | { kind: 'choose'; message: string; options: { id: string; label: string; checked: boolean }[] };

type Answer<Q extends Question> = Q extends { kind: 'input' }
    ? string
    : Q extends { kind: 'pick' }
      ? string
      : Q extends { kind: 'confirm' }
        ? { checked: boolean; numbers: Record<string, number> }
        : string[];

export function ask<Q extends Question>(question: Q, t: (text: string) => string): Promise<Answer<Q> | null> {
    return new Promise((resolve) => {
        const host = document.createElement('div');
        document.body.append(host);
        const dispose = render(
            () =>
                dialog(question, t, (answer) => {
                    dispose();
                    host.remove();
                    resolve(answer as Answer<Q> | null);
                }),
            host,
        );
    });
}

function dialog(
    question: Question,
    t: (text: string) => string,
    onAnswer: (answer: string | { checked: boolean; numbers: Record<string, number> } | string[] | null) => void,
) {
    const [text, setText] = createSignal(question.kind === 'input' ? question.value : '');
    const [checked, setChecked] = createSignal(
        question.kind === 'confirm' ? (question.checkbox?.checked ?? false) : false,
    );
    const [chosen, setChosen] = createSignal(
        new Set(question.kind === 'choose' ? question.options.filter((o) => o.checked).map((o) => o.id) : []),
    );
    const [numbers, setNumbers] = createSignal<Record<string, number>>(
        question.kind === 'confirm'
            ? Object.fromEntries((question.numbers ?? []).map((field) => [field.id, field.value]))
            : {},
    );
    const answer = () => {
        if (question.kind === 'input') {
            if (question.editor !== undefined) return text();
            return text().trim() === '' ? null : text().trim();
        }
        if (question.kind === 'confirm') return { checked: checked(), numbers: numbers() };
        return [...chosen()];
    };
    const toggle = (id: string, on: boolean) => {
        const next = new Set(chosen());
        if (on) next.add(id);
        else next.delete(id);
        setChosen(next);
    };
    const message = question.message;
    const detail = question.kind === 'confirm' || question.kind === 'pick' ? question.detail : undefined;
    const body = question.kind === 'pick' || question.kind === 'confirm' ? question.body : undefined;
    const picks = question.kind === 'pick' ? question.options : undefined;
    const editor = question.kind === 'input' ? question.editor : undefined;
    const checkbox = question.kind === 'confirm' ? question.checkbox : undefined;
    const numberFields = question.kind === 'confirm' ? question.numbers : undefined;
    const options = question.kind === 'choose' ? question.options : undefined;
    const isInput = question.kind === 'input';
    let element: HTMLDialogElement | undefined;
    onSettled(() => element?.showModal());

    return (
        <dialog
            ref={(el: HTMLDialogElement) => {
                element = el;
                askedByInput(el);
            }}
            class="popup"
            onCancel={(event) => {
                event.preventDefault();
                onAnswer(null);
            }}
        >
            <form
                class="popup-body"
                method="dialog"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (question.kind !== 'pick' && (question.kind !== 'confirm' || question.canConfirm?.() !== false))
                        onAnswer(answer());
                }}
            >
                <div class="popup-content">
                    <h3 class="popup-header">{message}</h3>
                    <Show when={detail}>{(detailText) => <p>{detailText()}</p>}</Show>
                    <Show when={body}>{(draw) => draw()()}</Show>
                </div>
                <Show when={isInput && editor === undefined}>
                    {
                        <input
                            class="popup-input text_pole"
                            autofocus
                            value={text()}
                            onInput={(event) => setText(event.currentTarget.value)}
                        />
                    }
                </Show>
                <Show when={editor}>
                    {(ports) => (
                        <>
                            <CountSlot
                                class="popup_input_count"
                                count={(host) => ports().count(host, { draft: true })}
                                text={text}
                            />
                            <div
                                class="popup-input"
                                ref={elementSetup<HTMLDivElement>((host) => {
                                    const opened = ports().editor(host, text(), 0, setText, () => onAnswer(null));
                                    return () => opened.stop();
                                })}
                            />
                        </>
                    )}
                </Show>
                <Show when={numberFields}>
                    {(fields) => (
                        <div class="popup-inputs">
                            <For each={fields()}>
                                {(field) => (
                                    <label class="popup-input-label">
                                        <span>{field.label}</span>
                                        <input
                                            type="number"
                                            class="text_pole"
                                            min={field.min}
                                            step="1"
                                            value={numbers()[field.id]}
                                            onInput={(event) => {
                                                const value = Math.max(
                                                    field.min,
                                                    Math.floor(Number(event.currentTarget.value)),
                                                );
                                                if (Number.isFinite(value))
                                                    setNumbers({ ...numbers(), [field.id]: value });
                                            }}
                                        />
                                    </label>
                                )}
                            </For>
                        </div>
                    )}
                </Show>
                <Show when={checkbox}>
                    {(box) => (
                        <label class="checkbox_label">
                            <input
                                type="checkbox"
                                checked={checked()}
                                onChange={(event) => setChecked(event.currentTarget.checked)}
                            />
                            <span>{box().label}</span>
                        </label>
                    )}
                </Show>
                <Show when={options}>
                    {(list) => (
                        <div class="popup-inputs">
                            <For each={list()}>
                                {(option) => (
                                    <label class="checkbox_label">
                                        <input
                                            type="checkbox"
                                            checked={chosen().has(option.id)}
                                            onChange={(event) => toggle(option.id, event.currentTarget.checked)}
                                        />
                                        <span>{option.label}</span>
                                    </label>
                                )}
                            </For>
                        </div>
                    )}
                </Show>
                <div class="popup-controls">
                    <Show
                        when={picks}
                        fallback={
                            <button
                                type="submit"
                                class="popup-button-ok menu_button"
                                disabled={question.kind === 'confirm' && question.canConfirm?.() === false}
                            >
                                {t('OK')}
                            </button>
                        }
                    >
                        {(choices) => (
                            <For each={choices()}>
                                {(option) => (
                                    <button type="button" class="menu_button" onClick={() => onAnswer(option.id)}>
                                        {option.label}
                                    </button>
                                )}
                            </For>
                        )}
                    </Show>
                    <button type="button" class="popup-button-cancel menu_button" onClick={() => onAnswer(null)}>
                        {t('Cancel')}
                    </button>
                </div>
            </form>
        </dialog>
    );
}
