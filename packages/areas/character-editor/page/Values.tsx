import { useTab, useUi } from '@st/page/context';
import { CARD_VIEW } from '../protocol.ts';
import type { CardValue, CardView, TextField, ValueField } from '../protocol.ts';
import type { OldPage } from './ports.ts';

// The values a card lacks are drawn as their defaults in public/script.js (`talkativeness_default` and the rest).
const DEPTH_DEFAULT = 4;
const ROLE_DEFAULT = 'system';
const TALKATIVENESS_DEFAULT = 0.5;
const ROLES = [
    { value: 'system', label: 'System' },
    { value: 'user', label: 'User' },
    { value: 'assistant', label: 'Assistant' },
];

// Sets a value field from a control: stored over the value it showed, else the control shows the value now.
function useSet(old: OldPage) {
    const client = useTab().client;
    const card = client.view<CardView>(CARD_VIEW);
    const value = (field: ValueField): CardValue => card()?.card?.values[field] ?? null;
    const set = (field: ValueField, next: CardValue) => {
        void client.send('characterEditor.set', { field, value: next, base: value(field) }).then((result) => {
            if (!result.ok) old.failed(result.error);
        });
    };
    return { value, set };
}

// The character's note's depth and role.
export function NoteDepth(props: { old: OldPage }) {
    const { t } = useUi();
    const { value, set } = useSet(props.old);
    const depth = () => {
        const now = value('depth_prompt_depth');
        return typeof now === 'number' ? now : DEPTH_DEFAULT;
    };
    const role = () => {
        const now = value('depth_prompt_role');
        return typeof now === 'string' ? now : ROLE_DEFAULT;
    };
    return (
        <div class="character-editor-note-place">
            <label data-field="depth_prompt_depth">
                {t('@ Depth')}
                <input
                    type="number"
                    class="text_pole character-editor-depth"
                    min="0"
                    max="9999"
                    step="1"
                    value={depth()}
                    onChange={(event) => {
                        const next = Number(event.currentTarget.value);
                        if (Number.isInteger(next) && next >= 0) set('depth_prompt_depth', next);
                        else event.currentTarget.value = String(depth());
                    }}
                />
            </label>
            <label data-field="depth_prompt_role">
                {t('Role')}
                <select
                    class="text_pole character-editor-role"
                    value={role()}
                    onChange={(event) => set('depth_prompt_role', event.currentTarget.value)}
                >
                    {ROLES.map((each) => (
                        <option value={each.value}>{t(each.label)}</option>
                    ))}
                </select>
            </label>
        </div>
    );
}

// How often the character speaks in a group with natural order.
export function Talkativeness(props: { old: OldPage }) {
    const { t } = useUi();
    const { value, set } = useSet(props.old);
    const now = () => {
        const stored = value('talkativeness');
        const number = typeof stored === 'string' ? Number(stored) : stored;
        return typeof number === 'number' && Number.isFinite(number) ? number : TALKATIVENESS_DEFAULT;
    };
    return (
        <label class="character-editor-talkativeness" data-field="talkativeness">
            {t('Talkativeness')}
            <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={now()}
                aria-valuetext={`${Math.round(now() * 100)}%`}
                onChange={(event) => set('talkativeness', Number(event.currentTarget.value))}
            />
            <span class="character-editor-talkativeness-value">{Math.round(now() * 100)}%</span>
        </label>
    );
}

const ORIGINAL = '{{original}}';
// The prefix the box adds: the default prompt, then the field's own text on the next line.
const ORIGINAL_PREFIX = `${ORIGINAL}\n`;
const LEADING_ORIGINAL = /^\{\{original\}\}\n?/;

// Whether the prompt field includes the default prompt first (`{{original}}` at its start). Off when `{{original}}`
// is elsewhere in it, which the person placed themselves.
export function Original(props: { field: TextField; old: OldPage }) {
    const { t } = useUi();
    const client = useTab().client;
    const card = client.view<CardView>(CARD_VIEW);
    const text = () => card()?.card?.text[props.field] ?? '';
    const leading = () => LEADING_ORIGINAL.test(text());
    const elsewhere = () => text().replace(LEADING_ORIGINAL, '').includes(ORIGINAL);
    let made = 0;
    const toggle = (on: boolean) => {
        const now = text();
        const removed = now.match(LEADING_ORIGINAL)?.[0] ?? '';
        const change = on
            ? { from: 0, to: 0, insert: ORIGINAL_PREFIX, deleted: '' }
            : { from: 0, to: removed.length, insert: '', deleted: removed };
        const next = on ? ORIGINAL_PREFIX + now : now.slice(removed.length);
        // An id outside the field editor's own (`fieldWriter`'s `page/`), so the editor takes it as another's write.
        const id = `original:${Date.now()}:${++made}`;
        void client
            .send('characterEditor.write', { field: props.field, text: next, changes: [change], change: id })
            .then((result) => {
                if (!result.ok) props.old.failed(result.error);
            });
    };
    return (
        <label class="character-editor-original checkbox_label">
            <input
                type="checkbox"
                checked={leading()}
                disabled={elsewhere()}
                onChange={(event) => toggle(event.currentTarget.checked)}
            />
            {t('Include the default prompt first ({{original}})')}
        </label>
    );
}
