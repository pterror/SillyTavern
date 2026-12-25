/** @jsxImportSource @st/kit */
import { Picker, Show, Status } from '@st/kit';
import type { OnChange, PickerOption, View } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import { VIEW } from '../protocol.ts';
import type { PersonasView } from '../protocol.ts';

/** The control of a setting whose value is a persona's id. */
export function PersonaPicker(props: { setting: string; value: unknown; onChange: OnChange<unknown> }): View {
    const view = useTab().client.view<PersonasView>(VIEW);
    const value = () =>
        props.value === null || props.value === undefined || props.value === '' ? null : String(props.value);
    const options = (personas: PersonasView['personas']): PickerOption[] => {
        const listed = personas.map(({ character, name, title }) => ({
            id: character,
            label: title === '' ? text`${name}` : text`${name} (${title})`,
        }));
        const chosen = value();
        // Any character can be played, and one that is gone can still be named here.
        return chosen === null || listed.some(({ id }) => id === chosen)
            ? listed
            : [{ id: chosen, label: text`Someone who isn’t in Personas` }, ...listed];
    };
    return (
        <Show when={view()} fallback={<Status tone="busy" text={text`Loading…`} />}>
            {(current) => <Picker options={options(current().personas)} value={value()} onChange={props.onChange} />}
        </Show>
    );
}
