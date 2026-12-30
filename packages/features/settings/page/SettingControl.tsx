/** @jsxImportSource @st/kit */
import {
    Badge,
    Button,
    ChipsField,
    ColorField,
    Field,
    For,
    Link,
    NumberField,
    Picker,
    RangeField,
    Select,
    Show,
    Status,
    Switch,
    TextEditor,
    TextField,
} from '@st/kit';
import type { Child, View } from '@st/kit';
import { createSignal } from 'solid-js';
import { text } from '@st/protocol/text';
import { tokenOf } from '../protocol.ts';
import type { Control, ShownSetting } from '../settings-index.js';
import { useEditors } from './editors.ts';
import type { EditorComponent, Editors } from './editors.ts';
import { shownSetting, useSetting } from './setting.ts';
import { useTokenPreview } from './token-preview.ts';
import type { SettingState, StatedAt } from './setting.ts';

const asText = (value: unknown): string =>
    typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const asNumber = (value: unknown): number => {
    const number = typeof value === 'number' ? value : Number(value ?? 0);
    return Number.isFinite(number) ? number : 0;
};
const asList = (value: unknown): readonly string[] =>
    Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

const jsonOf = (value: unknown): string =>
    value === null || value === undefined ? '' : JSON.stringify(value, null, 2);
// TextEditor's json check has refused what doesn't parse, so this parses.
const parsed = (typed: string): unknown => (typed.trim() === '' ? null : JSON.parse(typed));

// The control for one kind. An exhaustive switch: a new kind is a type error until it has a component. Null for an
// editor the root has none for. `preview`: a value a control moves through before it is set.
function controlOf(
    setting: string,
    control: Control,
    state: SettingState,
    editorOf: (editor: keyof Editors) => EditorComponent | null,
    preview: (value: unknown) => void,
): Child {
    switch (control.kind) {
        case 'range':
            return (
                <RangeField
                    value={asNumber(state.value())}
                    min={state.range(control).min}
                    max={state.range(control).max}
                    step={state.range(control).step}
                    disabled={state.disabled()}
                    onChange={state.set}
                    onPreview={(value) => {
                        if (value !== null) preview(value);
                    }}
                />
            );
        case 'number':
            return (
                <NumberField
                    value={asNumber(state.value())}
                    min={control.min}
                    max={control.max}
                    step={control.step}
                    disabled={state.disabled()}
                    onChange={state.set}
                />
            );
        case 'toggle':
            return <Switch value={state.value() === true} disabled={state.disabled()} onChange={state.set} />;
        case 'choice':
            return (
                <Select
                    value={asText(state.value())}
                    options={state.offered(control.options).map((option) => ({
                        value: String(option.value),
                        label: option.label,
                        help: option.help,
                        group: option.group,
                    }))}
                    disabled={state.disabled()}
                    onChange={(chosen) =>
                        state.set(control.options.find((option) => String(option.value) === chosen)?.value ?? chosen)
                    }
                />
            );
        case 'text':
            return <TextField value={asText(state.value())} disabled={state.disabled()} onChange={state.set} />;
        case 'prompt':
            return (
                <TextEditor
                    syntax="prompt"
                    value={asText(state.value())}
                    disabled={state.disabled()}
                    onChange={state.set}
                />
            );
        case 'code':
            return control.language === 'json' ? (
                <TextEditor
                    syntax="json"
                    value={jsonOf(state.value())}
                    disabled={state.disabled()}
                    onChange={(typed) => state.set(parsed(typed))}
                />
            ) : (
                <TextEditor
                    syntax={control.language}
                    value={asText(state.value())}
                    disabled={state.disabled()}
                    onChange={state.set}
                />
            );
        case 'color':
            return (
                <ColorField
                    value={asText(state.value())}
                    disabled={state.disabled()}
                    onChange={state.set}
                    onPreview={(value) => {
                        if (value !== null) preview(value);
                    }}
                />
            );
        case 'list':
            return <ChipsField value={asList(state.value())} disabled={state.disabled()} onChange={state.set} />;
        case 'pick': {
            const Own = editorOf(`pick:${control.from}`);
            if (Own !== null) return <Own setting={setting} value={state.value()} onChange={state.set} />;
            const options = () =>
                (state.pick()?.options ?? []).map((option) => ({ id: option.value, label: text`${option.label}` }));
            const secret = () => state.pick()?.secret === true;
            // A secret is never matched against the options: the Picker searches the saved keys by label, and a new
            // one is typed masked beside it, saved by the source, which then sets it.
            const onTyped = (many: boolean) => {
                const list = state.pick();
                if (list === undefined || list.secret) return undefined;
                if (list.edits) return state.create;
                return many ? (typed: string) => state.set([...asList(state.value()), typed]) : state.set;
            };
            const picker = control.many ? (
                <Picker
                    multiple
                    options={options()}
                    value={asList(state.value())}
                    disabled={state.disabled()}
                    onChange={state.set}
                    onTyped={onTyped(true)}
                />
            ) : (
                <Picker
                    options={options()}
                    value={asText(state.value()) === '' ? null : asText(state.value())}
                    disabled={state.disabled()}
                    onChange={state.set}
                    onTyped={onTyped(false)}
                />
            );
            return [
                picker,
                <Show when={state.pick()?.failed}>{(why) => <Status tone="error" text={text`${why()}`} />}</Show>,
                <Show when={secret() && state.pick()?.edits === true}>
                    <TextField
                        kind="secret"
                        label={text`New key`}
                        placeholder={text`New key`}
                        value=""
                        disabled={state.disabled()}
                        onChange={state.create}
                    />
                </Show>,
            ];
        }
        case 'editor': {
            const Editor = editorOf(control.of);
            return Editor === null ? null : <Editor setting={setting} value={state.value()} onChange={state.set} />;
        }
    }
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A change made here. `to`: the value it set, or null if that isn't known, as when it was removed from its level. */
type Change = { readonly restore: () => Promise<void>; readonly to: { readonly value: unknown } | null };

/**
 * One setting declaration: its Field (label, unit, help, where the value comes from, unset and reset, links) and the
 * control its `control.kind` names. Hidden where it doesn't apply (mode, backends). With `at`, the setting as that
 * level states it (a preset's): its value there, changed there, and removable from it.
 */
export function SettingControl(props: {
    setting: string;
    data: ShownSetting;
    at?: StatedAt | undefined;
    /** As a Field's. */
    reveal?: object | null | undefined;
}): View {
    const saved = useSetting(props.setting, props.data, () => props.at);
    const editors = useEditors();
    const previewToken = useTokenPreview();
    // A token setting's preview shows on its custom property at once, until the write that follows settles.
    const preview = (value: unknown) => {
        const token = tokenOf(props.data, value);
        if (token !== null) previewToken(token.property, token.value);
    };
    const [changes, setChanges] = createSignal<readonly Change[]>([]);
    const undoably = async (to: { value: unknown } | null, make: () => Promise<void>) => {
        const restore = saved.restorer();
        await make();
        if (restore !== null) setChanges((made) => [...made, { restore, to }]);
    };
    // Not offered once something else has changed the setting since, which undoing would take back too.
    const undoable = () => {
        const last = changes().at(-1);
        return last !== undefined && (last.to === null || sameValue(last.to.value, saved.value())) ? last : undefined;
    };
    const undo = async (change: Change) => {
        await change.restore();
        setChanges((made) => made.filter((each) => each !== change));
    };
    const state: SettingState = {
        ...saved,
        set: (value) => {
            // An editor's changes are to a list the user wrote; other controls are set back as they were set.
            if (props.data.control.kind === 'editor') return undoably({ value }, () => saved.set(value));
            const sent = saved.set(value);
            const token = props.data.token;
            if (token !== undefined) void sent.finally(() => previewToken(token, null));
            return sent;
        },
        unset: () => undoably(null, saved.unset),
        reset: () => undoably({ value: props.data.default }, saved.reset),
    };
    const resettable = () =>
        props.data.default !== undefined && !state.disabled() && !sameValue(state.value(), props.data.default);
    return (
        <Show when={state.visible()}>
            <Field
                setting={props.setting}
                reveal={props.reveal}
                of={state.level()}
                label={props.data.label}
                unit={props.data.unit}
                help={props.data.help}
                adornments={[
                    <Show when={state.source()}>{(source) => <Badge text={source()} of={state.level()} />}</Show>,
                    <Show when={state.unsettable()}>
                        <Button
                            label={props.at === undefined ? text`Remove override` : text`Remove this setting`}
                            icon="clear"
                            iconOnly
                            onPress={state.unset}
                        />
                    </Show>,
                    <Show when={resettable()}>
                        <Button label={text`Restore default`} icon="reset" iconOnly onPress={state.reset} />
                    </Show>,
                    <Show when={undoable()}>
                        {(change) => <Button label={text`Undo`} icon="undo" onPress={() => undo(change())} />}
                    </Show>,
                ]}
                links={<For each={state.links()}>{(link) => <Link label={link.label} url={link.url} />}</For>}
            >
                {controlOf(props.setting, props.data.control, state, editors, preview)}
            </Field>
        </Show>
    );
}

/** The control of setting `setting`, found by name, for a page of another feature (given by the root). */
export function NamedSetting(props: { setting: string }): View {
    return (
        <Show when={shownSetting(props.setting)}>
            {(data) => <SettingControl setting={props.setting} data={data()} />}
        </Show>
    );
}
