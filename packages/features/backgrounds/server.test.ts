import type { BackgroundsView, ShownView } from './protocol.ts';
import { expect, test } from 'vite-plus/test';
import { backgroundsFeature, bestTitle } from './server.ts';
import type { ImageThumbnails, Ports, Range, StoredOptions, SystemFile } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };

const LEVELS = ['default', 'preset:p1', 'user', 'device', 'world', 'character', 'bookmarks', 'chat', 'tab'];

// Per-level options, resolved like the settings cascade: the narrowest level in range that sets a field wins.
function world(
    files: Partial<SystemFile>[],
    options: StoredOptions = {},
    chat: string[] | null = [],
    images: Record<string, ImageThumbnails> = {},
) {
    const state = {
        files: files.map((f) => ({
            animated: false,
            color: null,
            added: null,
            folders: [],
            thumbnail: null,
            thumbnail_still: null,
            file: '',
            ...f,
        })),
        folders: [] as { id: string; name: string; cover: string | null }[],
        levels: { user: { ...options } } as Record<string, StoredOptions>,
        range: { from: 'default', to: 'user' } as Range,
        chat,
        deletedImages: [] as string[],
    };
    const resolve = (range: Range | null) => {
        const { from, to } = range ?? { from: 'default', to: 'tab' };
        const stored: StoredOptions = {};
        const levels: Record<string, string> = {};
        for (const level of LEVELS.slice(LEVELS.indexOf(from), LEVELS.indexOf(to) + 1)) {
            Object.assign(stored, state.levels[level]);
            for (const field of Object.keys(state.levels[level] ?? {})) levels[field] = level;
        }
        return { stored, levels };
    };
    const ports: Ports = {
        files: {
            list: async () => state.files,
            folders: async () => state.folders,
            save: async (_u, upload) => {
                state.files.push({ ...state.files[0]!, file: upload.name, folders: [] });
                return upload.name;
            },
            copyIn: async (_u, _path, name) => {
                state.files.push({ ...state.files[0]!, file: name, folders: [] });
                return name;
            },
            rename: async (_u, file, to) => {
                const found = state.files.find((f) => f.file === file);
                if (!found || state.files.some((f) => f.file === to)) return false;
                found.file = to;
                return true;
            },
            remove: async (_u, file) => void (state.files = state.files.filter((f) => f.file !== file)),
            createFolder: async (_u, name) =>
                void state.folders.push({ id: `f${state.folders.length}`, name, cover: null }),
            renameFolder: async () => {},
            deleteFolder: async () => {},
            setCover: async (_u, id, file) => {
                for (const f of state.folders) if (f.id === id) f.cover = file;
            },
            addToFolder: async (_u, id, names) => {
                for (const f of state.files) if (names.includes(f.file)) f.folders = [...f.folders, id];
            },
            removeFromFolder: async () => {},
            setFolders: async () => {},
        },
        chat: {
            list: async () => state.chat,
            write: async (_c, list) => {
                if (!state.chat) throw new Error('no chat');
                state.chat = list;
            },
            saveImage: async (_c, upload) => `user/images/Cara/${upload.name}`,
            deleteImage: async (_c, path) => void state.deletedImages.push(path),
            images: async (_c, paths) => Object.fromEntries(paths.flatMap((p) => (images[p] ? [[p, images[p]]] : []))),
        },
        options: {
            read: async (_c, range) => resolve(range),
            write: async (_c, range, change) => {
                const level = (state.levels[range.to] ??= {}) as Record<string, unknown>;
                for (const [field, value] of Object.entries(change)) {
                    if (value === undefined) delete level[field];
                    else level[field] = value;
                }
                return null;
            },
        },
        range: async () => state.range,
    };
    const feature = backgroundsFeature(ports);
    const context: ActionContext = {
        user,
        session: 's',
        actsFor: 's',
        device: null,
        chat: { tree: '1' },
        upload: null,
    };
    const view = () => feature.views['backgrounds']!(context) as Promise<BackgroundsView>;
    const shown = () => feature.views['backgrounds.shown']!(context) as Promise<ShownView>;
    const act = (type: string, payload: unknown, upload: ActionContext['upload'] = null): Promise<ActionResult> =>
        feature.actions[type]!({ ...context, upload }, payload);
    return { state, view, shown, act };
}

test('states a pick at the top of the range, and shows it', async () => {
    const w = world([{ file: 'a.png' }, { file: 'b.png' }]);
    expect(await w.act('backgrounds.select', { file: 'b.png' })).toEqual({
        changed: ['backgrounds', 'backgrounds.shown'],
    });
    expect((await w.view()).selected).toBe('b.png');
    expect((await w.shown()).url).toBe('backgrounds/b.png');
    expect(w.state.levels['user']).toEqual({ name: 'b.png' });
});

test('reads within the range, and shows what every level resolves', async () => {
    const w = world([{ file: 'a.png' }, { file: 'b.png' }], { name: 'a.png' });
    w.state.range = { from: 'default', to: 'character' };
    await w.act('backgrounds.select', { file: 'b.png' });
    expect(w.state.levels['character']).toEqual({ name: 'b.png' });
    w.state.range = { from: 'default', to: 'user' };
    expect((await w.view()).selected).toBe('a.png');
    expect((await w.shown()).url).toBe('backgrounds/b.png');
});

test('takes back the background the top level states', async () => {
    const w = world([{ file: 'a.png' }, { file: 'b.png' }], { name: 'a.png' });
    w.state.levels['chat'] = { name: 'b.png' };
    expect((await w.view()).selectedAtTop).toBe(true);
    w.state.range = { from: 'default', to: 'chat' };
    expect(await w.view()).toMatchObject({ selected: 'b.png', selectedAtTop: true });
    expect(await w.act('backgrounds.unset', { field: 'name' })).toEqual({
        changed: ['backgrounds', 'backgrounds.shown'],
    });
    expect(w.state.levels['chat']).toEqual({});
    expect(await w.view()).toMatchObject({ selected: 'a.png', selectedAtTop: false });
});

test('rejects a pick when the range ends at the defaults', async () => {
    const w = world([{ file: 'a.png' }]);
    w.state.range = { from: 'default', to: 'default' };
    expect(await w.act('backgrounds.select', { file: 'a.png' })).toMatchObject({ rejected: expect.any(String) });
    expect(await w.act('backgrounds.options', { fitting: 'cover' })).toMatchObject({ rejected: expect.any(String) });
});

test("picks and shows a chat's image by its path", async () => {
    const path = 'user/images/Cara/x y.png';
    const w = world([{ file: 'a.png' }], { name: 'a.png' }, [path]);
    await w.act('backgrounds.select', { file: path });
    expect((await w.view()).selected).toBe(path);
    expect((await w.shown()).url).toBe('user/images/Cara/x%20y.png');
});

test('rejects chat actions and lists no chat images with no chat open', async () => {
    const w = world([{ file: 'a.png' }], {}, null);
    expect(
        await w.act(
            'backgrounds.upload',
            { chat: true },
            { path: '/tmp/x', name: 'x.png', type: 'image/png', size: 1 },
        ),
    ).toMatchObject({ rejected: expect.any(String) });
    expect((await w.view()).chat).toBeNull();
});

test('adds an upload as a system background or a chat image', async () => {
    const w = world([{ file: 'a.png' }]);
    const upload = { path: '/tmp/x', name: 'new.png', type: 'image/png', size: 1 };
    await w.act('backgrounds.upload', { chat: false }, upload);
    expect((await w.view()).selected).toBe('new.png');
    await w.act('backgrounds.upload', { chat: true }, upload);
    expect(w.state.chat).toEqual(['user/images/Cara/new.png']);
});

test('picks the next background after deleting the one picked', async () => {
    const w = world([{ file: 'a.png' }, { file: 'b.png' }, { file: 'c.png' }], { name: 'b.png' });
    await w.act('backgrounds.delete', { file: 'b.png', chat: false, deleteFile: false });
    expect(w.state.levels['user']?.name).toBe('c.png');
    await w.act('backgrounds.delete', { file: 'c.png', chat: false, deleteFile: false });
    expect(w.state.levels['user']?.name).toBe('a.png');
    await w.act('backgrounds.delete', { file: 'a.png', chat: false, deleteFile: false });
    expect(w.state.levels['user']?.name).toBe('__transparent.png');
});

test('removes a deleted chat image, its file, and the pick of it', async () => {
    const path = 'user/images/Cara/x.png';
    const w = world([{ file: 'a.png' }], { name: path }, [path]);
    await w.act('backgrounds.delete', { file: path, chat: true, deleteFile: true });
    expect(w.state.chat).toEqual([]);
    expect(w.state.deletedImages).toEqual([path]);
    expect(w.state.levels['user']?.name).toBe('__transparent.png');
});

test('keeps the extension on rename, follows the pick, and rejects a taken name', async () => {
    const w = world([{ file: 'a.png' }, { file: 'b.png' }], { name: 'a.png' });
    await w.act('backgrounds.rename', { file: 'a.png', name: 'forest' });
    expect(w.state.levels['user']?.name).toBe('forest.png');
    expect(await w.act('backgrounds.rename', { file: 'forest.png', name: 'b' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('sorts by title or age in either direction', async () => {
    const w = world(
        [
            { file: 'b.png', added: 1 },
            { file: 'A.png', added: 3 },
            { file: 'c.png', added: 2 },
        ],
        {},
        ['user/images/x/2.png', 'user/images/x/1.png'],
    );
    const order = async (sortOrder: string) => {
        await w.act('backgrounds.options', { sortOrder });
        const view = await w.view();
        return [view.system.map((b) => b.title).join(','), view.chat?.map((b) => b.title).join(',')];
    };
    expect(await order('az')).toEqual(['A,b,c', '1,2']);
    expect(await order('za')).toEqual(['c,b,A', '2,1']);
    expect(await order('oldest')).toEqual(['b,c,A', '2,1']);
    expect(await order('newest')).toEqual(['A,c,b', '1,2']);
});

test('normalizes stored options', async () => {
    const w = world([{ file: 'a.png' }], { fitting: 'sideways', sortOrder: 'random', tileSize: 4000 });
    expect((await w.view()).options).toEqual({
        fitting: 'classic',
        animatedThumbnails: true,
        sortOrder: 'az',
        tileSize: 480,
    });
    expect((await w.shown()).fitting).toBe('classic');
    expect((await world([{ file: 'a.png' }]).view()).options.tileSize).toBeNull();
});

test('animates thumbnails unless animated thumbnails are off', async () => {
    const w = world([
        {
            file: 'loop.gif',
            animated: true,
            thumbnail: '/thumbnail/a1.f200.full.webp',
            thumbnail_still: '/thumbnail/s1.f200.full.webp',
        },
    ]);
    expect((await w.view()).system[0]?.thumbnail).toBe('/thumbnail/a1.f200.full.webp');
    await w.act('backgrounds.options', { animatedThumbnails: false });
    expect((await w.view()).system[0]?.thumbnail).toBe('/thumbnail/s1.f200.full.webp');
    expect((await w.shown()).animatedThumbnails).toBe(false);
});

test('uses server thumbnails for chat images', async () => {
    const path = 'user/images/Cara/loop.gif';
    const w = world([{ file: 'a.png' }], {}, [path], {
        [path]: {
            thumbnail: '/thumbnail/a2.f200.full.webp',
            thumbnail_still: '/thumbnail/s2.f200.full.webp',
            animated: true,
        },
    });
    const tile = (await w.view()).chat?.[0];
    expect(tile).toMatchObject({ thumbnail: '/thumbnail/a2.f200.full.webp', animated: true, url: path });
    await w.act('backgrounds.options', { animatedThumbnails: false });
    expect((await w.view()).chat?.[0]?.thumbnail).toBe('/thumbnail/s2.f200.full.webp');
});

test("uses the cover file's thumbnail for a folder, else its first member's", async () => {
    const w = world([
        { file: 'a.png', folders: ['f'], thumbnail: '/thumbnail/a.f200.webp' },
        { file: 'b.png', folders: ['f'], thumbnail: '/thumbnail/b.f200.webp' },
    ]);
    await w.act('backgrounds.folders.create', { name: 'F' });
    const id = (await w.view()).folders[0]?.id ?? '';
    await w.act('backgrounds.folders.add', { files: ['a.png', 'b.png'], folders: [id] });
    expect((await w.view()).folders[0]?.cover).toBe('/thumbnail/a.f200.webp');
    await w.act('backgrounds.folders.cover', { id, file: 'b.png' });
    expect((await w.view()).folders[0]?.cover).toBe('/thumbnail/b.f200.webp');
});

test('picks the longest title an LLM reply names', () => {
    const files = ['forest.png', 'forest at night.jpg', 'tavern.png'];
    expect(bestTitle(files, 'The scene moves to the Forest at night.')).toBe('forest at night.jpg');
    expect(bestTitle(files, 'tavern')).toBe('tavern.png');
    expect(bestTitle(files, 'a dark night')).toBe('forest at night.jpg');
    expect(bestTitle(files, 'space station')).toBeNull();
});

test('states a model-picked background at the top of the range', async () => {
    const w = world([{ file: 'forest.png' }, { file: 'tavern.png' }], { name: 'tavern.png' });
    w.state.range = { from: 'default', to: 'character' };
    await w.act('backgrounds.pickByTitle', { reply: 'the forest' });
    expect(w.state.levels['character']?.name).toBe('forest.png');
    expect(w.state.levels['user']?.name).toBe('tavern.png');
});

test('rejects a non-image upload', async () => {
    const w = world([{ file: 'a.png' }]);
    expect(
        await w.act(
            'backgrounds.upload',
            { chat: false },
            { path: '/tmp/x', name: 'x.html', type: 'text/html', size: 1 },
        ),
    ).toMatchObject({ rejected: expect.any(String) });
});
