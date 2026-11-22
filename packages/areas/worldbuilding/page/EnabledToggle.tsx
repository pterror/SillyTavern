import { useUi } from '@st/page/context';
import type { CardSettings } from '../protocol.ts';
import { useWb } from './context.ts';
import { switched } from './cardSettings.ts';
import { fill } from './format.ts';

// Switches an entry on or off in one action; off never comes into the prompt.
export function EnabledToggle(props: { book: string; entry: string; name: string; cardSettings: CardSettings }) {
    const { t } = useUi();
    const wb = useWb();
    const on = () => props.cardSettings.comesIn !== 'never';
    return (
        <button
            type="button"
            role="switch"
            class={[
                'wb-toggle fa-solid fa-fw',
                { 'fa-toggle-on': on(), 'fa-toggle-off': !on(), 'wb-toggle-off': !on() },
            ]}
            aria-checked={on() ? 'true' : 'false'}
            aria-label={fill(t('${0} enabled'), props.name)}
            title={on() ? t('Enabled') : t('Disabled')}
            onClick={(event) => {
                event.stopPropagation();
                void wb.edit('worldbuilding.setEntrySettings', {
                    book: props.book,
                    entry: props.entry,
                    version: props.cardSettings.version,
                    fields: switched(props.cardSettings),
                });
            }}
        />
    );
}
