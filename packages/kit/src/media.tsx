import { Match, Switch } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useTextString } from './text.tsx';
import type { MediaProps } from './api.ts';

/** A picture, which opens whole in a tab of the browser, a video or a sound. */
export function Media(props: MediaProps): JSX.Element {
    const string = useTextString();
    const label = () => string(props.label);
    return (
        <span data-kit="media" data-of={props.kind} data-small={props.small === true ? '' : undefined}>
            <Switch>
                <Match when={props.kind === 'image'}>
                    <a href={props.url} target="_blank" rel="noopener noreferrer" title={label()}>
                        <img src={props.url} alt={label()} loading="lazy" referrerpolicy="no-referrer" />
                    </a>
                </Match>
                <Match when={props.kind === 'video'}>
                    <video src={props.url} aria-label={label()} preload="metadata" controls />
                </Match>
                <Match when={props.kind === 'audio'}>
                    <audio src={props.url} aria-label={label()} preload="metadata" controls />
                </Match>
            </Switch>
        </span>
    );
}
