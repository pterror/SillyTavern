import { levelName } from '@st/protocol/levels';
import { useUi } from './context.ts';

// A level by its slider name, in its color (`[data-level]`, `public/css/settings-panel.css`). `name`: the place's own
// name, as the slider gives it (a device's).
export function LevelName(props: { level: string; name?: string | null }) {
    const { t } = useUi();
    const label = () => t(levelName(props.level));
    return (
        <span class="settings_level_name" data-level={props.level}>
            {props.name === undefined || props.name === null ? label() : `${label()} (${props.name})`}
        </span>
    );
}
