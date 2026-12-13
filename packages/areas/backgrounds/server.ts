import { actions, FITTINGS, SORT_ORDERS, TILE_SIZE, VIEW, CHAT_VIEW } from './protocol.ts';
import type { Background, BackgroundsView, ChatBackgroundsView, Fitting, Ref, SortOrder } from './protocol.ts';
import { defineArea } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User, ViewContext } from '@st/server-ui';

export type SystemFile = {
    file: string;
    animated: boolean;
    color: string | null;
    added: number | null;
    folders: string[];
    thumbnail: string | null;
    thumbnail_still: string | null;
};

export type ImageThumbnails = { thumbnail: string | null; thumbnail_still: string | null; animated: boolean };

export type StoredOptions = {
    name?: string;
    fitting?: string;
    animatedThumbnails?: boolean;
    sortOrder?: string;
    tileSize?: number;
};

export type Ports = {
    files: {
        list(user: User): Promise<SystemFile[]>;
        folders(user: User): Promise<{ id: string; name: string; cover: string | null }[]>;
        save(user: User, upload: Upload): Promise<string>;
        copyIn(user: User, path: string, name: string): Promise<string>;
        rename(user: User, file: string, to: string): Promise<boolean>;
        remove(user: User, file: string): Promise<void>;
        createFolder(user: User, name: string): Promise<void>;
        renameFolder(user: User, id: string, name: string): Promise<void>;
        deleteFolder(user: User, id: string): Promise<void>;
        setCover(user: User, id: string, file: string): Promise<void>;
        addToFolder(user: User, id: string, files: string[]): Promise<void>;
        removeFromFolder(user: User, id: string, files: string[]): Promise<void>;
        setFolders(user: User, file: string, ids: string[]): Promise<void>;
    };
    chat: {
        // The chat's own backgrounds, and the background its chat statement names (its lock).
        read(context: ViewContext): Promise<{ list: string[]; locked: string | null } | null>;
        write(context: ViewContext, change: { list: string[] }): Promise<void>;
        saveImage(context: ViewContext, upload: Upload): Promise<string>;
        deleteImage(context: ViewContext, path: string): Promise<void>;
        images(context: ViewContext, paths: string[]): Promise<Record<string, ImageThumbnails>>;
    };
    // The `background.<field>` settings as the tab resolves them; `beneathChat` sets its chat's statements aside.
    options: {
        read(context: ViewContext, at?: StatedAt): Promise<StoredOptions>;
        // States each field given where the settings cascade edits it: at the place its value comes from, with
        // `beneathChat` from the places besides the chat's, or at the tab's chat. An undefined field is taken back.
        write(context: ViewContext, change: OptionsChange, at?: StatedAt): Promise<void>;
    };
};

// Each held as the setting `background.<field>`.
export const OPTION_FIELDS = [
    'name',
    'fitting',
    'animatedThumbnails',
    'sortOrder',
    'tileSize',
] as const satisfies readonly (keyof StoredOptions)[];

export type OptionsChange = { [K in keyof StoredOptions]?: StoredOptions[K] | undefined };

export type StatedAt = 'chat' | 'beneathChat';

const DEFAULT_FILE = '__transparent.png';

const fileOrDefault = (name: string | undefined) => (name === undefined || name === '' ? DEFAULT_FILE : name);

// A background setting names a file of the backgrounds folder, whose name holds no `/`, or another image by its path.
export const refOfName = (name: string): Ref => ({ file: name, chat: name.includes('/') });

const systemUrl = (file: string) => `backgrounds/${encodeURIComponent(file)}`;
const chatUrl = (path: string) => encodeURI(path);
const titleOf = (file: string) => {
    const name = file.split('/').pop() ?? file;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
};

function sortBy<T>(items: T[], order: SortOrder, title: (item: T) => string, age: (item: T, index: number) => number) {
    const rows = items.map((item, index) => ({ item, title: title(item), age: age(item, index) }));
    type Row = (typeof rows)[number];
    const byTitle = (a: Row, b: Row) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    const byAge = (a: Row, b: Row) => a.age - b.age;
    const compare =
        order === 'az'
            ? byTitle
            : order === 'za'
              ? (a: Row, b: Row) => byTitle(b, a)
              : order === 'oldest'
                ? byAge
                : (a: Row, b: Row) => byAge(b, a);
    return rows.sort(compare).map((row) => row.item);
}

function optionsOf(stored: StoredOptions): BackgroundsView['options'] {
    return {
        fitting: (FITTINGS as readonly string[]).includes(stored.fitting ?? '')
            ? (stored.fitting as Fitting)
            : 'classic',
        animatedThumbnails: stored.animatedThumbnails !== false,
        sortOrder: (SORT_ORDERS as readonly string[]).includes(stored.sortOrder ?? '')
            ? (stored.sortOrder as SortOrder)
            : 'az',
        tileSize:
            typeof stored.tileSize === 'number' && Number.isFinite(stored.tileSize)
                ? Math.min(TILE_SIZE.max, Math.max(TILE_SIZE.min, Math.round(stored.tileSize)))
                : null,
    };
}

export function backgroundsArea(ports: Ports) {
    const read = async (context: ViewContext): Promise<BackgroundsView> => {
        const [files, folders, stored, own] = await Promise.all([
            ports.files.list(context.user),
            ports.files.folders(context.user),
            ports.options.read(context),
            ports.options.read(context, 'beneathChat'),
        ]);
        const options = optionsOf(stored);
        const thumbnailOf = (f: SystemFile) =>
            (!options.animatedThumbnails && f.thumbnail_still !== null ? f.thumbnail_still : f.thumbnail) ??
            systemUrl(f.file);
        const system: Background[] = sortBy(
            files,
            options.sortOrder,
            (f) => f.file,
            (f) => f.added ?? 0,
        ).map((f) => ({
            id: f.file,
            file: f.file,
            title: titleOf(f.file),
            url: systemUrl(f.file),
            thumbnail: thumbnailOf(f),
            animated: f.animated,
            color: f.color,
            folders: f.folders,
        }));
        return {
            system,
            folders: folders.map((f) => {
                const cover =
                    (f.cover !== null ? files.find((x) => x.file === f.cover) : undefined) ??
                    files.find((x) => x.folders.includes(f.id));
                return { id: f.id, name: f.name, cover: cover ? (cover.thumbnail ?? systemUrl(cover.file)) : null };
            }),
            selected: refOfName(fileOrDefault(own.name)),
            options,
        };
    };

    const readChat = async (context: ViewContext): Promise<ChatBackgroundsView> => {
        const [stored, chat] = await Promise.all([ports.options.read(context), ports.chat.read(context)]);
        const { sortOrder, animatedThumbnails } = optionsOf(stored);
        const images = chat ? await ports.chat.images(context, chat.list) : {};
        const thumbnailOf = (path: string) => {
            const image = images[path];
            const still = image?.thumbnail_still ?? null;
            const thumbnail = !animatedThumbnails && still !== null ? still : image?.thumbnail;
            return thumbnail ?? chatUrl(path);
        };
        const locked = chat?.locked != null ? refOfName(chat.locked) : null;
        const background = refOfName(fileOrDefault(stored.name));
        return {
            chat: chat
                ? {
                      backgrounds: sortBy(
                          chat.list,
                          sortOrder,
                          (path) => titleOf(path),
                          (_path, index) => index,
                      ).map((path) => ({
                          id: path,
                          file: path,
                          title: titleOf(path),
                          url: chatUrl(path),
                          thumbnail: thumbnailOf(path),
                          animated: images[path]?.animated ?? false,
                          color: null,
                          folders: [],
                      })),
                      locked,
                  }
                : null,
            background: { url: background.chat ? chatUrl(background.file) : systemUrl(background.file) },
        };
    };

    const changed: ActionResult = { changed: [VIEW, CHAT_VIEW] };
    const noChat: ActionResult = { rejected: 'Open a chat first.' };

    const pick = (context: ViewContext, file: string, at?: StatedAt) =>
        ports.options.write(context, { name: file }, at);

    const lock = async (context: ActionContext, ref: Ref | null) => {
        const chat = await ports.chat.read(context);
        if (!chat) return noChat;
        const file = ref?.file ?? fileOrDefault((await ports.options.read(context, 'beneathChat')).name);
        await pick(context, file, 'chat');
        return changed;
    };
    const unlock = (context: ViewContext) => ports.options.write(context, { name: undefined }, 'chat');

    return defineArea({
        schemas: actions,
        views: { [VIEW]: read, [CHAT_VIEW]: readChat },
        followChat: [CHAT_VIEW],
        actions: {
            'backgrounds.select': async (context, { file, chat: isChat, forUser }) => {
                if (isChat) return lock(context, { file, chat: true });
                await pick(context, file, forUser ? 'beneathChat' : undefined);
                return changed;
            },
            'backgrounds.lock': async (context, { background }) => lock(context, background),
            'backgrounds.unlock': async (context) => {
                if (!(await ports.chat.read(context))) return noChat;
                await unlock(context);
                return changed;
            },
            'backgrounds.upload': async (context, { chat: toChat }) => {
                if (!context.upload) return { rejected: 'Choose a file.' };
                if (!context.upload.type.startsWith('image/')) return { rejected: 'Backgrounds must be images.' };
                if (!toChat) {
                    const file = await ports.files.save(context.user, context.upload);
                    await pick(context, file, 'beneathChat');
                    return changed;
                }
                const chat = await ports.chat.read(context);
                if (!chat) return noChat;
                const path = await ports.chat.saveImage(context, context.upload);
                await ports.chat.write(context, { list: [...chat.list, path] });
                return changed;
            },
            'backgrounds.rename': async (context, { file, name }) => {
                const extension = /\.[^./]+$/.exec(file)?.[0] ?? '';
                const to = `${name}${extension}`;
                if (to === file) return changed;
                if (!(await ports.files.rename(context.user, file, to)))
                    return { rejected: `Can’t rename to “${to}”: the name is taken or the file is missing.` };
                if ((await ports.options.read(context, 'beneathChat')).name === file)
                    await pick(context, to, 'beneathChat');
                if ((await ports.chat.read(context))?.locked === file) await pick(context, to, 'chat');
                return changed;
            },
            'backgrounds.delete': async (context, { file, chat: isChat, deleteFile }) => {
                const chat = await ports.chat.read(context);
                const wasLocked = chat?.locked === file;
                if (isChat) {
                    if (!chat) return noChat;
                    await ports.chat.write(context, { list: chat.list.filter((path) => path !== file) });
                    if (wasLocked) await unlock(context);
                    if (deleteFile) await ports.chat.deleteImage(context, file);
                    return changed;
                }
                const view = await read(context);
                const before = view.system.map((b) => b.file);
                await ports.files.remove(context.user, file);
                if (wasLocked) await unlock(context);
                if (view.selected.file === file) {
                    const at = before.indexOf(file);
                    await pick(context, before[at + 1] ?? before[at - 1] ?? DEFAULT_FILE, 'beneathChat');
                }
                return changed;
            },
            'backgrounds.copyToSystem': async (context, { file, name }) => {
                const chat = await ports.chat.read(context);
                if (!chat) return noChat;
                const extension = /\.[^./]+$/.exec(file)?.[0] ?? '';
                await ports.files.copyIn(context.user, file, `${name}${extension}`);
                await ports.chat.write(context, { list: chat.list.filter((path) => path !== file) });
                return changed;
            },
            'backgrounds.addToChat': async (context, { file }) => {
                const chat = await ports.chat.read(context);
                if (!chat) return noChat;
                if (!chat.list.includes(file)) await ports.chat.write(context, { list: [...chat.list, file] });
                await pick(context, file, 'chat');
                return changed;
            },
            'backgrounds.pickByTitle': async (context, { reply }) => {
                const files = await ports.files.list(context.user);
                const match = bestTitle(
                    files.map((f) => f.file),
                    reply,
                );
                if (match === null) return { rejected: 'No matching background.' };
                await pick(context, match);
                return changed;
            },
            'backgrounds.options': async (context, change) => {
                await ports.options.write(context, {
                    ...(change.fitting === undefined ? {} : { fitting: change.fitting }),
                    ...(change.animatedThumbnails === undefined
                        ? {}
                        : { animatedThumbnails: change.animatedThumbnails }),
                    ...(change.sortOrder === undefined ? {} : { sortOrder: change.sortOrder }),
                    ...(change.tileSize === undefined ? {} : { tileSize: change.tileSize }),
                });
                return changed;
            },
            'backgrounds.folders.create': async (context, { name }) => {
                await ports.files.createFolder(context.user, name);
                return changed;
            },
            'backgrounds.folders.rename': async (context, { id, name }) => {
                await ports.files.renameFolder(context.user, id, name);
                return changed;
            },
            'backgrounds.folders.delete': async (context, { id }) => {
                await ports.files.deleteFolder(context.user, id);
                return changed;
            },
            'backgrounds.folders.cover': async (context, { id, file }) => {
                await ports.files.setCover(context.user, id, file);
                return changed;
            },
            'backgrounds.folders.add': async (context, { files, folders }) => {
                for (const id of folders) await ports.files.addToFolder(context.user, id, files);
                return changed;
            },
            'backgrounds.folders.remove': async (context, { files, folder }) => {
                await ports.files.removeFromFolder(context.user, folder, files);
                return changed;
            },
            'backgrounds.folders.set': async (context, { file, folders }) => {
                await ports.files.setFolders(context.user, file, folders);
                return changed;
            },
        },
    });
}

export function bestTitle(files: string[], reply: string): string | null {
    const said = reply.toLowerCase();
    const titled = files
        .map((file) => ({ file, title: titleOf(file).toLowerCase() }))
        .filter((t) => t.title.length > 0);
    const contained = titled.filter((t) => said.includes(t.title)).sort((a, b) => b.title.length - a.title.length)[0];
    if (contained) return contained.file;
    const words = new Set(said.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
    let best: { file: string; shared: number } | null = null;
    for (const t of titled) {
        const shared = t.title.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '' && words.has(w)).length;
        if (shared > 0 && (!best || shared > best.shared)) best = { file: t.file, shared };
    }
    return best?.file ?? null;
}
