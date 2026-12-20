import { expect, test } from 'vite-plus/test';
import { EMPTY_NAME_STYLES } from '@st/protocol/name-styles';
import type { ActionContext, User } from '@st/server-ui';
import { PREVIEW_VIEW } from './protocol.ts';
import { activationsFeature } from './server.ts';

const user: User = { handle: 'u', directories: { root: '/u' } };
const tab = (session: string): ActionContext => ({
    user,
    session,
    actsFor: session,
    device: null,
    chat: null,
    upload: null,
});

test("a preview's answer carries the preview of the message, in the tab that asked", async () => {
    const feature = activationsFeature({
        panel: async () => ({ entries: [], cut: [] }),
        nameStylesOf: async () => EMPTY_NAME_STYLES,
    });
    const preview = feature.actions['activations.preview'];
    const read = feature.views[PREVIEW_VIEW];
    if (!preview || !read) throw new Error('no preview');
    expect(await preview(tab('a'), { message: 'm1' })).toEqual({ changed: [], opensViews: [PREVIEW_VIEW] });
    expect(await read(tab('a'))).toMatchObject({ message: 'm1' });
    expect(await read(tab('b'))).toMatchObject({ message: null });
});
