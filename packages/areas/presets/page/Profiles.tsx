import { Show, createSignal } from 'solid-js';
import { useUi } from '@st/page/context';
import { Select } from '@st/page/select';
import { VIEW } from '../protocol.ts';
import type { PresetsView } from '../protocol.ts';

import type { PresetsCompat } from './compat.ts';

/** The connection profile picker: a profile replaces the one the range's top level selects. */
export function Profiles(props: { old: PresetsCompat; id: string }) {
    const { client, t } = useUi();
    const view = client.view<PresetsView>(VIEW);
    const profiles = () => view()?.profiles;
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    const pick = async (name: string) => {
        if (busy()) return;
        setBusy(true);
        setError('');
        try {
            await props.old.pickProfile(name);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            setBusy(false);
        }
    };
    return (
        <section class="st-profiles" aria-label={t('Connection profile')} aria-busy={busy() ? 'true' : 'false'}>
            <Select
                id={props.id}
                label={t('Connection profile')}
                value={profiles()?.selected ?? ''}
                options={[
                    { value: '', label: t('<None>') },
                    ...(profiles()?.names ?? []).map((name) => ({ value: name, label: name })),
                ]}
                disabled={busy() || !profiles()}
                onChange={(name, reject) => {
                    reject();
                    void pick(name);
                }}
            />
            <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
        </section>
    );
}
