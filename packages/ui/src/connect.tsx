import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import { KitProvider, Notices } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import type { AppNotices } from '@st/page/app';
import { connectionNotices } from '@st/page/connection-notices';
import { openDevice } from '@st/page/device';
import type { Device } from '@st/page/device';
import { createNotices } from '@st/page/notices';
import { hostPopoversInModals } from '@st/page/popover';
import { openSession } from '@st/page/session';
import type { Session } from '@st/page/session';
import { openTranslation } from '@st/page/translation';
import type { Translation } from '@st/page/translation';
import { addKitStyle } from './kit-root.tsx';

/** What a window has before its page is drawn. */
export type Connected = {
    session: Session;
    device: Device;
    translation: Translation;
    notices: AppNotices;
    /** Where notices are: the setting `theme/toastr_position`. */
    placeNotices: (place: string) => void;
};

/** The first step of the page's start. It resolves once the server answered; until then, what is wrong is said. */
export async function connect(): Promise<Connected> {
    hostPopoversInModals(document);
    addKitStyle(document);
    const translation = openTranslation();
    document.documentElement.lang = translation.language;
    const { notices, shown } = createNotices();
    const [place, setPlace] = createSignal('top_center');
    const kit: Kit = {
        translate: translation.translate,
        locale: translation.language,
        keys: () => undefined,
        command: () => undefined,
    };
    const host = document.createElement('div');
    document.body.append(host);
    render(
        () => (
            <KitProvider value={kit}>
                <Notices notices={shown()} place={place()} />
            </KitProvider>
        ),
        host,
    );
    const device = openDevice();
    const [session] = await Promise.all([
        openSession({ device: device.id, ...connectionNotices(notices, () => location.reload()) }),
        translation.ready,
    ]);
    return { session, device, translation, notices, placeNotices: (at) => void setPlace(at) };
}
