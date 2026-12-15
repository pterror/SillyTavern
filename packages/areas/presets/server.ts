import { defineArea } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { ChatOwner } from '@st/protocol';
import { actions, FAMILIES, VIEW } from './protocol.ts';
import type { AnyPreset, Catalog, Family, Preset, PresetsView } from './protocol.ts';

// Where a tab reads and writes its selections: the tab, the owner of its chat and its range of settings levels, as the
// settings area resolves them, so a selection is shown and written at the level the tab's settings are.
export type Scope = ViewContext & { owner: ChatOwner | null; range: { from: string; to: string } };

export type Ports = {
    scopeOf(context: ViewContext): Promise<Scope>;
    // `select` and `order` answer why nothing was written, or null.
    settingsHashes(scope: Scope): Promise<Record<string, number>>;
    list(scope: Scope, family: Family): Promise<Catalog>;
    select(scope: Scope, family: Family, name: string): Promise<string | null>;
    current(scope: Scope, family: Family): Promise<Record<string, unknown>>;
    /** `warnings`: what of the preset couldn't be imported. */
    save(user: User, family: Family, preset: Preset): Promise<{ name: string; warnings: string[] } | null>;
    rename(user: User, family: Family, name: string, to: string): Promise<string | null>;
    remove(user: User, family: Family, name: string): Promise<boolean>;
    defaults(user: User, family: Family, name: string): Promise<Record<string, unknown> | null>;
    order(scope: Scope, family: Family, names: string[]): Promise<string | null>;
    connection(scope: Scope): Promise<Record<string, unknown>>;
    // Of the list of every preset; each answers why nothing was written, or null.
    all(scope: Scope): Promise<AnyPreset[]>;
    create(scope: Scope, name: string, from: string | null): Promise<string | null>;
    renamePreset(user: User, name: string, to: string): Promise<string | null>;
    removePreset(user: User, name: string): Promise<string | null>;
    // Stores the preset's statements, replacing those of the one with the name.
    putPreset(user: User, name: string, settings: Record<string, unknown>): Promise<string | null>;
    switchPreset(scope: Scope, name: string, on: boolean): Promise<string | null>;
};

export function presetsArea(ports: Ports) {
    const changed = { changed: [VIEW, 'settings'] };
    const exists = async (scope: Scope, family: Family, name: string) =>
        (await ports.list(scope, family)).presets.some((preset) => preset.name === name);
    const atDefaults = { rejected: 'Defaults can’t be changed.' };
    const written = (refused: string | null) => (refused === null ? changed : { rejected: refused });
    const select = async (scope: Scope, family: Family, name: string) => {
        if (scope.range.to === 'default') return atDefaults;
        const refused = await ports.select(scope, family, name);
        return refused === null ? changed : { rejected: refused };
    };
    const save = async (scope: Scope, family: Family, name: string, data: Record<string, unknown>, activate = true) => {
        if (family === 'kobold' && name === 'gui') return { rejected: 'GUI settings are not a saved preset.' };
        if (activate && scope.range.to === 'default') return atDefaults;
        const saved = await ports.save(scope.user, family, { name, data });
        if (saved === null || saved.name === '') return { rejected: 'The preset could not be saved.' };
        const done = activate ? await select(scope, family, saved.name) : changed;
        return saved.warnings.length > 0 ? { ...done, outcome: { warnings: saved.warnings } } : done;
    };
    return defineArea({
        schemas: actions,
        views: {
            [VIEW]: async (context): Promise<PresetsView> => {
                const scope = await ports.scopeOf(context);
                return Object.assign(
                    Object.fromEntries(
                        await Promise.all(FAMILIES.map(async (family) => [family, await ports.list(scope, family)])),
                    ),
                    {
                        all: await ports.all(scope),
                        connection: await ports.connection(scope),
                        settingsHashes: await ports.settingsHashes(scope),
                    },
                ) as PresetsView;
            },
        },
        followChat: [VIEW],
        actions: {
            'presets.select': async (context, { family, name }) => {
                const scope = await ports.scopeOf(context);
                const none = (family === 'kobold' && name === 'gui') || (family === 'connection' && name === '');
                if (!none && !(await exists(scope, family, name))) return { rejected: 'The preset no longer exists.' };
                return select(scope, family, name);
            },
            'presets.save': async (context, { family, name, activate }) => {
                if (family === 'kobold' && name === 'gui') return { rejected: 'Cannot update GUI settings.' };
                const scope = await ports.scopeOf(context);
                return save(scope, family, name, await ports.current(scope, family), activate);
            },
            'presets.import': async (context, { family, name, data, overwrite, activate }) => {
                const scope = await ports.scopeOf(context);
                if (!overwrite && (await exists(scope, family, name)))
                    return { rejected: 'A preset with that name already exists.' };
                return save(scope, family, name, data, activate);
            },
            'presets.rename': async (context, { family, name, to }) => {
                const scope = await ports.scopeOf(context);
                if (!(await exists(scope, family, name))) return { rejected: 'The preset no longer exists.' };
                const selected = (await ports.list(scope, family)).selected === name;
                if (selected && scope.range.to === 'default') return atDefaults;
                const renamed = await ports.rename(scope.user, family, name, to);
                if (renamed === null || renamed === '') return { rejected: 'The name is invalid or already taken.' };
                return selected ? select(scope, family, renamed) : changed;
            },
            'presets.delete': async (context, { family, name }) => {
                const scope = await ports.scopeOf(context);
                const before = await ports.list(scope, family);
                if (!before.presets.some((preset) => preset.name === name))
                    return { rejected: 'The preset no longer exists.' };
                if (before.selected === name && scope.range.to === 'default') return atDefaults;
                if (!(await ports.remove(scope.user, family, name)))
                    return { rejected: 'The preset could not be deleted.' };
                if (before.selected === name) {
                    // No profile follows a deleted one: a profile is no setting every connection has.
                    const next =
                        family === 'connection'
                            ? ''
                            : (before.presets.find((preset) => preset.name !== name)?.name ??
                              (family === 'kobold' ? 'gui' : ''));
                    return select(scope, family, next);
                }
                return changed;
            },
            'presets.restore': async (context, { family, name }) => {
                const scope = await ports.scopeOf(context);
                if (!(await exists(scope, family, name))) return { rejected: 'The preset no longer exists.' };
                const defaults = await ports.defaults(scope.user, family, name);
                if (defaults && Object.keys(defaults).length === 0)
                    return { rejected: 'The shipped preset could not be read.' };
                if (defaults) return save(scope, family, name, defaults);
                return select(scope, family, name);
            },
            'presets.all.create': async (context, { name, from }) => {
                const scope = await ports.scopeOf(context);
                if ((await ports.all(scope)).some((preset) => preset.name === name))
                    return { rejected: 'A preset with that name already exists.' };
                return written(await ports.create(scope, name, from ?? null));
            },
            'presets.all.rename': async (context, { name, to }) =>
                written(await ports.renamePreset(context.user, name, to)),
            'presets.all.delete': async (context, { name }) => written(await ports.removePreset(context.user, name)),
            'presets.all.import': async (context, { name, settings, overwrite }) => {
                const scope = await ports.scopeOf(context);
                if (!overwrite && (await ports.all(scope)).some((preset) => preset.name === name))
                    return { rejected: 'A preset with that name already exists.' };
                return written(await ports.putPreset(context.user, name, settings));
            },
            'presets.all.switch': async (context, { name, on }) => {
                const scope = await ports.scopeOf(context);
                if (scope.range.to === 'default') return atDefaults;
                return written(await ports.switchPreset(scope, name, on));
            },
            'presets.order': async (context, { family, names }) => {
                const scope = await ports.scopeOf(context);
                const catalog = await ports.list(scope, family);
                const available = new Set(catalog.presets.map((preset) => preset.name));
                if (
                    names.length !== available.size ||
                    new Set(names).size !== names.length ||
                    names.some((name) => !available.has(name))
                )
                    return { rejected: 'The preset list changed. Open the order editor again.' };
                const refused = await ports.order(scope, family, names);
                return refused === null ? changed : { rejected: refused };
            },
        },
    });
}
