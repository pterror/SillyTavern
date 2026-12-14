import { useUi } from './context.ts';

// The names the settings level slider gives its levels; wherever a page says where a value comes from it names the
// level so, in the level's color (`[data-level]`, `public/css/settings-panel.css`).
export const LEVEL_NAMES: Record<string, string> = {
    default: 'Default',
    preset: 'Preset',
    user: 'User',
    device: 'This device',
    world: 'World',
    group: 'Group',
    character: 'Character',
    bookmarks: 'Bookmarks',
    chat: 'Chat',
    tab: 'This tab',
};

// A level by its slider name, in its color. `name`: the place's own name, as the slider gives it (a device's).
export function LevelName(props: { level: string; name?: string | null }) {
    const { t } = useUi();
    const label = () => t(LEVEL_NAMES[props.level] ?? props.level);
    return (
        <span class="settings_level_name" data-level={props.level}>
            {props.name === undefined || props.name === null ? label() : `${label()} (${props.name})`}
        </span>
    );
}
