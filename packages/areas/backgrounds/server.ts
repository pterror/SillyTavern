import { actions, FITTINGS, OPTION_FIELDS, SORT_ORDERS, TILE_SIZE, VIEW, SHOWN_VIEW } from './protocol.ts';
import type { Background, BackgroundsView, Fitting, Options, ShownView, SortOrder } from './protocol.ts';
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

// A range of settings levels, broadest first, as the settings area names them.
export type Range = { from: string; to: string };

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
    // The images the tab's chat keeps; null with no chat open.
    chat: {
        list(context: ViewContext): Promise<string[] | null>;
        write(context: ViewContext, list: string[]): Promise<void>;
        saveImage(context: ViewContext, upload: Upload): Promise<string>;
        deleteImage(context: ViewContext, path: string): Promise<void>;
        images(context: ViewContext, paths: string[]): Promise<Record<string, ImageThumbnails>>;
    };
    // The `background.<field>` settings, held and resolved as every other setting is.
    options: {
        // As the tab resolves them within `range`; with none, across every level. `levels`: the level each stated
        // field comes from.
        read(
            context: ViewContext,
            range: Range | null,
        ): Promise<{ stored: StoredOptions; levels: { [K in keyof StoredOptions]?: string } }>;
        // States each field where the settings panels write a setting in `range`; an undefined field is taken back.
        // Answers why nothing was written, or null.
        write(context: ViewContext, range: Range, change: OptionsChange): Promise<string | null>;
    };
    // The tab's range of settings levels, which its level slider states.
    range(context: ViewContext): Promise<Range>;
};

export { OPTION_FIELDS };
OPTION_FIELDS satisfies readonly (keyof StoredOptions)[];

export type OptionsChange = { [K in keyof StoredOptions]?: StoredOptions[K] | undefined };

const DEFAULT_FILE = '__transparent.png';

const fileOrDefault = (name: string | undefined) => (name === undefined || name === '' ? DEFAULT_FILE : name);

const systemUrl = (file: string) => `backgrounds/${encodeURIComponent(file)}`;
const imageUrl = (path: string) => encodeURI(path);
// A background setting names a file of the backgrounds folder, whose name holds no `/`, or another image by its path.
const urlOf = (name: string) => (name.includes('/') ? imageUrl(name) : systemUrl(name));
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

function optionsOf(stored: StoredOptions): Options {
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
        const range = await ports.range(context);
        const [files, folders, { stored, levels }, chat] = await Promise.all([
            ports.files.list(context.user),
            ports.files.folders(context.user),
            ports.options.read(context, range),
            ports.chat.list(context),
        ]);
        const options = optionsOf(stored);
        const images = chat ? await ports.chat.images(context, chat) : {};
        const shownThumbnail = (thumbnail: string | null, still: string | null) =>
            !options.animatedThumbnails && still !== null ? still : thumbnail;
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
            thumbnail: shownThumbnail(f.thumbnail, f.thumbnail_still) ?? systemUrl(f.file),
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
            chat: chat
                ? sortBy(
                      chat,
                      options.sortOrder,
                      (path) => titleOf(path),
                      (_path, index) => index,
                  ).map((path) => {
                      const image = images[path];
                      return {
                          id: path,
                          file: path,
                          title: titleOf(path),
                          url: imageUrl(path),
                          thumbnail:
                              shownThumbnail(image?.thumbnail ?? null, image?.thumbnail_still ?? null) ??
                              imageUrl(path),
                          animated: image?.animated ?? false,
                          color: null,
                          folders: [],
                      };
                  })
                : null,
            selected: fileOrDefault(stored.name),
            selectedAtTop: levels.name === range.to,
            options,
        };
    };

    const readShown = async (context: ViewContext): Promise<ShownView> => {
        const { stored } = await ports.options.read(context, null);
        const { fitting, animatedThumbnails } = optionsOf(stored);
        return { url: urlOf(fileOrDefault(stored.name)), fitting, animatedThumbnails };
    };

    const changed: ActionResult = { changed: [VIEW, SHOWN_VIEW] };
    const noChat: ActionResult = { rejected: 'Open a chat first.' };
    const atDefaults: ActionResult = { rejected: 'Defaults can’t be changed.' };

    // States the options at the top of the tab's range, as a setting's edit is.
    const state = async (context: ActionContext, change: OptionsChange): Promise<ActionResult> => {
        const range = await ports.range(context);
        if (range.to === 'default') return atDefaults;
        const refused = await ports.options.write(context, range, change);
        return refused === null ? changed : { rejected: refused };
    };
    const pick = (context: ActionContext, file: string) => state(context, { name: file });

    // Removing the background the settings name names the next one of its list instead.
    const pickAfterRemoving = async (
        context: ActionContext,
        before: BackgroundsView,
        list: Background[],
        file: string,
    ) => {
        if (before.selected !== file) return changed;
        const at = list.findIndex((b) => b.file === file);
        return pick(context, list[at + 1]?.file ?? list[at - 1]?.file ?? DEFAULT_FILE);
    };

    return defineArea({
        schemas: actions,
        views: { [VIEW]: read, [SHOWN_VIEW]: readShown },
        followChat: [VIEW, SHOWN_VIEW],
        actions: {
            'backgrounds.select': async (context, { file }) => pick(context, file),
            'backgrounds.upload': async (context, { chat: toChat }) => {
                if (!context.upload) return { rejected: 'Choose a file.' };
                if (!context.upload.type.startsWith('image/')) return { rejected: 'Backgrounds must be images.' };
                if (!toChat) return pick(context, await ports.files.save(context.user, context.upload));
                const chat = await ports.chat.list(context);
                if (!chat) return noChat;
                const path = await ports.chat.saveImage(context, context.upload);
                await ports.chat.write(context, [...chat, path]);
                return changed;
            },
            'backgrounds.rename': async (context, { file, name }) => {
                const extension = /\.[^./]+$/.exec(file)?.[0] ?? '';
                const to = `${name}${extension}`;
                if (to === file) return changed;
                const selected = (await read(context)).selected === file;
                if (!(await ports.files.rename(context.user, file, to)))
                    return { rejected: `Can’t rename to “${to}”: the name is taken or the file is missing.` };
                return selected ? pick(context, to) : changed;
            },
            'backgrounds.delete': async (context, { file, chat: isChat, deleteFile }) => {
                const before = await read(context);
                if (isChat) {
                    if (!before.chat) return noChat;
                    await ports.chat.write(
                        context,
                        before.chat.map((b) => b.file).filter((path) => path !== file),
                    );
                    if (deleteFile) await ports.chat.deleteImage(context, file);
                    return pickAfterRemoving(context, before, before.chat, file);
                }
                await ports.files.remove(context.user, file);
                return pickAfterRemoving(context, before, before.system, file);
            },
            'backgrounds.copyToSystem': async (context, { file, name }) => {
                const chat = await ports.chat.list(context);
                if (!chat) return noChat;
                const extension = /\.[^./]+$/.exec(file)?.[0] ?? '';
                await ports.files.copyIn(context.user, file, `${name}${extension}`);
                await ports.chat.write(
                    context,
                    chat.filter((path) => path !== file),
                );
                return changed;
            },
            'backgrounds.unset': async (context, { field }) => state(context, { [field]: undefined }),
            'backgrounds.pickByTitle': async (context, { reply }) => {
                const files = await ports.files.list(context.user);
                const match = bestTitle(
                    files.map((f) => f.file),
                    reply,
                );
                if (match === null) return { rejected: 'No matching background.' };
                return pick(context, match);
            },
            'backgrounds.options': async (context, change) =>
                state(context, {
                    ...(change.fitting === undefined ? {} : { fitting: change.fitting }),
                    ...(change.animatedThumbnails === undefined
                        ? {}
                        : { animatedThumbnails: change.animatedThumbnails }),
                    ...(change.sortOrder === undefined ? {} : { sortOrder: change.sortOrder }),
                    ...(change.tileSize === undefined ? {} : { tileSize: change.tileSize }),
                }),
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
