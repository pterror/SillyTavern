import type { JSX } from '@solidjs/web';
import { useUi } from '@st/page/context';
import { placeOfPage } from '../protocol.ts';
import type { PageTag } from '../protocol.ts';
import { TAGS } from '../settings-index.js';
import { PlaceFields } from './place.tsx';

// Page tag `tag`'s generated settings page. `levels`: the level slider; `presets`: what picks a preset for the page.
export function SettingsPage(props: { tag: PageTag; levels: JSX.Element; presets?: JSX.Element }) {
    const { t } = useUi();
    return (
        <div class="settings-page" data-page={props.tag}>
            <h3 class="margin0">{t(TAGS[props.tag])}</h3>
            {props.levels}
            {props.presets}
            <PlaceFields place={placeOfPage(props.tag)} variant="cc" page />
        </div>
    );
}
