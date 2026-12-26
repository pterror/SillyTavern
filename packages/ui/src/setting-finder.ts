import { iconClass } from '@st/kit/host';
import type { AppClient } from '@st/page/app';
import type { Command } from '@st/page/commands';
import type { Text } from '@st/protocol/text';
import { isVisible, settingsOnPage } from '@st/settings/page';
import { PAGE_TAGS, TAGS, VIEW, pageIdOf, samplerSelectOf } from '@st/settings/protocol';
import type { SettingsView } from '@st/settings/protocol';

/**
 * The palette's rows for settings: one for each on a settings page that applies to the connection in use, named after
 * its page and itself. `open` shows page `page` at `setting`.
 */
export function settingFinder(options: {
    client: AppClient;
    editorOf: Parameters<typeof settingsOnPage>[2];
    t: (text: Text) => string;
    open: (page: string, setting: string) => void;
}): () => Command[] {
    const view = options.client.view<SettingsView>(VIEW);
    return () => {
        const current = view();
        if (current === undefined) return [];
        const samplers = samplerSelectOf(current);
        return PAGE_TAGS.flatMap((tag) => {
            const page = options.t(TAGS[tag]);
            return settingsOnPage(current, tag, options.editorOf)
                .filter(({ data }) => isVisible(data, current.api, samplers))
                .map(({ name, data }) => ({
                    id: `setting:${name}`,
                    label: `${page}: ${options.t(data.label)}`,
                    category: page,
                    icon: iconClass('settings'),
                    run: () => {
                        options.open(pageIdOf(tag), name);
                    },
                }));
        });
    };
}
