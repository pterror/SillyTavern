import { levelName } from '@st/protocol/levels';
import { useUi } from './context.ts';

// Colored via `[data-level]` in `public/css/settings-panel.css`. `name`: optional instance name (e.g. a device's),
// appended in parentheses.
export function LevelName(props: { level: string; name?: string | null }) {
    const { t } = useUi();
    const label = () => t(levelName(props.level));
    return (
        <span class="settings_level_name" data-level={props.level}>
            {props.name === undefined || props.name === null ? label() : `${label()} (${props.name})`}
        </span>
    );
}
