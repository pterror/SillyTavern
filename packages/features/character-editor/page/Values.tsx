/** @jsxImportSource @st/kit */
import { Field, NumberField, RangeField, Row, Select, Switch, UndoScope } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { CARD_VIEW } from '../protocol.ts';
import type { CardValue, CardView, SetOutcome, TextField, ValueField } from '../protocol.ts';
import type { Editing } from './editing.ts';

// Shown for values the card lacks; must match the defaults in public/script.js (`talkativeness_default` etc.).
const DEPTH_DEFAULT = 4;
const ROLE_DEFAULT = 'system';
const TALKATIVENESS_DEFAULT = 0.5;
const ROLES = [
    { value: 'system', label: text`System` },
    { value: 'user', label: text`User` },
    { value: 'assistant', label: text`Assistant` },
];

// Sets a value field, one set at a time, each based on the value it replaces: the last one set here until the card
// view shows it, else the view's. A refused one shows the current value again.
function useSet(editing: Editing) {
    const { client, touched } = editing;
    const card = client.view<CardView>(CARD_VIEW);
    const value = (field: ValueField): CardValue => card()?.card?.values[field] ?? null;
    const setHere = new Map<ValueField, { value: CardValue; over: CardValue }>();
    const baseOf = (field: ValueField) => {
        const shown = value(field);
        const own = setHere.get(field);
        if (own && shown === own.over) return own.value;
        setHere.delete(field);
        return shown;
    };
    let queue: Promise<unknown> = Promise.resolve();
    const set = (field: ValueField, next: CardValue) => {
        touched(field);
        const run = queue.then(async () => {
            const base = baseOf(field);
            const result = await client.send('characterEditor.set', { field, value: next, base });
            if (!result.ok) {
                setHere.delete(field);
                throw text`Not saved: ${result.error as Data}`;
            }
            if ('stale' in (result.outcome as SetOutcome)) {
                setHere.delete(field);
                throw text`Not saved: it was changed elsewhere.`;
            }
            setHere.set(field, { value: next, over: value(field) });
        });
        queue = run.catch(() => undefined);
        return run;
    };
    return { value, set };
}

// Depth and role of the character's note.
export function NoteDepth(props: { editing: Editing }) {
    const { value, set } = useSet(props.editing);
    const depth = () => {
        const now = value('depth_prompt_depth');
        return typeof now === 'number' ? now : DEPTH_DEFAULT;
    };
    const role = () => {
        const now = value('depth_prompt_role');
        return typeof now === 'string' ? now : ROLE_DEFAULT;
    };
    return (
        <Row>
            <UndoScope of={props.editing.scopes} part="depth_prompt_depth">
                <Field label={text`@ Depth`}>
                    <NumberField
                        value={depth()}
                        min={0}
                        max={9999}
                        step={1}
                        onChange={(next) => set('depth_prompt_depth', next)}
                    />
                </Field>
            </UndoScope>
            <UndoScope of={props.editing.scopes} part="depth_prompt_role">
                <Field label={text`Role`}>
                    <Select value={role()} options={ROLES} onChange={(next) => set('depth_prompt_role', next)} />
                </Field>
            </UndoScope>
        </Row>
    );
}

// How often the character speaks in a group chat with natural order.
export function Talkativeness(props: { editing: Editing }) {
    const { value, set } = useSet(props.editing);
    const now = () => {
        const stored = value('talkativeness');
        const number = typeof stored === 'string' ? Number(stored) : stored;
        return typeof number === 'number' && Number.isFinite(number) ? number : TALKATIVENESS_DEFAULT;
    };
    return (
        <UndoScope of={props.editing.scopes} part="talkativeness">
            <Field label={text`Talkativeness`} help={text`How often the character speaks when others are present.`}>
                <RangeField value={now()} min={0} max={1} step={0.05} onChange={(next) => set('talkativeness', next)} />
            </Field>
        </UndoScope>
    );
}

const ORIGINAL = '{{original}}';
// Prefix the switch inserts: the default prompt, with the field's own text on the next line.
const ORIGINAL_PREFIX = `${ORIGINAL}\n`;
const LEADING_ORIGINAL = /^\{\{original\}\}\n?/;

// Toggles a leading `{{original}}` (the default prompt first). Disabled if `{{original}}` appears elsewhere, since the
// user placed it there.
export function Original(props: { editing: Editing; field: TextField }) {
    const card = props.editing.client.view<CardView>(CARD_VIEW);
    const shown = () => card()?.card?.text[props.field] ?? '';
    const leading = () => LEADING_ORIGINAL.test(shown());
    const elsewhere = () => shown().replace(LEADING_ORIGINAL, '').includes(ORIGINAL);
    let made = 0;
    const toggle = async (on: boolean) => {
        props.editing.touched(props.field);
        const now = shown();
        const removed = now.match(LEADING_ORIGINAL)?.[0] ?? '';
        const change = on
            ? { from: 0, to: 0, insert: ORIGINAL_PREFIX, deleted: '' }
            : { from: 0, to: removed.length, insert: '', deleted: removed };
        const next = on ? ORIGINAL_PREFIX + now : now.slice(removed.length);
        // Not prefixed like `fieldWriter`'s ids (`page/`), so the editor treats it as an external write.
        const id = `original:${Date.now()}:${++made}`;
        const result = await props.editing.client.send('characterEditor.write', {
            field: props.field,
            text: next,
            changes: [change],
            change: id,
        });
        if (!result.ok) throw text`Not saved: ${result.error as Data}`;
    };
    return (
        <Switch
            label={text`Include the default prompt first ({{original}})`}
            value={leading()}
            disabled={elsewhere()}
            onChange={toggle}
        />
    );
}
