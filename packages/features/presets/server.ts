import { defineFeature } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import { actions, VIEW } from './protocol.ts';
import type { AnyPreset, BuiltIn, ImportKind, PresetsView, UpstreamKind } from './protocol.ts';

// The character whose settings the tab reads (its id) and the tab's range of settings levels, as the settings feature resolves them, so a preset applies at the level
// the tab's settings are written to.
// `applyRange`: the range ending at the level presets are applied at, which is never a preset.
export type Scope = ViewContext & {
    character: string | null;
    range: { from: string; to: string };
    applyRange: { from: string; to: string };
};

// Writes resolve to a refusal message, or null on success.
export type Ports = {
    scopeOf(context: ViewContext): Promise<Scope>;
    all(scope: Scope): Promise<AnyPreset[]>;
    create(scope: Scope, name: string, from: string | null): Promise<string | null>;
    builtIn(): BuiltIn[];
    createBuiltIn(user: User, name: string, id: string): Promise<string | null>;
    renamePreset(user: User, name: string, to: string): Promise<string | null>;
    removePreset(user: User, name: string): Promise<string | null>;
    // Replaces preset `name`'s statements with `settings`.
    putPreset(user: User, name: string, settings: Record<string, unknown>): Promise<string | null>;
    // Switches the preset on first at the top of `applyRange`. `show` also removes that level's statements of the
    // settings of the preset and of those it switches on, so their values take effect.
    applyPreset(scope: Scope, name: string, show: boolean): Promise<string | null>;
    // Writes `file`'s values into preset `name`. `warnings`: parts that couldn't be imported.
    importUpstream(
        user: User,
        kind: ImportKind,
        name: string,
        file: Record<string, unknown>,
    ): Promise<{ refused: string } | { warnings: string[] }>;
    exportUpstream(
        scope: Scope,
        kinds: UpstreamKind[],
    ): Promise<{ files: Partial<Record<UpstreamKind, Record<string, unknown>>>; warnings: string[] }>;
    // Whether the page puts setting `name` into effect, so a change of its value changes the settings feature's
    // APPLIED_VIEW.
    isApplied(name: string): boolean;
};

export function presetsFeature(ports: Ports) {
    const atDefaults = { rejected: 'Defaults can’t be changed.' };
    // The settings feature's views that read presets: the settings page's, and, when `applied` (the value of a setting
    // the page puts into effect may have changed), APPLIED_VIEW.
    const written = (refused: string | null, applied = false) =>
        refused === null
            ? { changed: [VIEW, 'settings', ...(applied ? ['settings.applied'] : [])] }
            : { rejected: refused };
    const holdsApplied = (preset: AnyPreset | undefined) =>
        preset !== undefined && Object.keys(preset.settings).some((name) => ports.isApplied(name));
    const named = async (scope: Scope, name: string) => (await ports.all(scope)).find((preset) => preset.name === name);
    return defineFeature({
        schemas: actions,
        saves: { 'presets.upstream.import': 'steps' },
        views: {
            [VIEW]: async (context): Promise<PresetsView> => ({
                all: await ports.all(await ports.scopeOf(context)),
                builtIn: ports.builtIn(),
            }),
        },
        followChat: [VIEW],
        actions: {
            'presets.all.create': async (context, { name, from, builtIn }) => {
                const scope = await ports.scopeOf(context);
                if ((await ports.all(scope)).some((preset) => preset.name === name))
                    return { rejected: 'A preset with that name already exists.' };
                if (builtIn !== undefined) return written(await ports.createBuiltIn(context.user, name, builtIn));
                return written(await ports.create(scope, name, from ?? null));
            },
            'presets.all.rename': async (context, { name, to }) =>
                written(await ports.renamePreset(context.user, name, to)),
            'presets.all.delete': async (context, { name }) => {
                const gone = await named(await ports.scopeOf(context), name);
                return written(await ports.removePreset(context.user, name), holdsApplied(gone));
            },
            'presets.all.import': async (context, { name, settings, overwrite }) => {
                const scope = await ports.scopeOf(context);
                const before = await named(scope, name);
                if (!overwrite && before !== undefined) return { rejected: 'A preset with that name already exists.' };
                const applied = holdsApplied(before) || Object.keys(settings).some((each) => ports.isApplied(each));
                return written(await ports.putPreset(context.user, name, settings), applied);
            },
            'presets.all.switchOn': async (context, { name, show }) => {
                const scope = await ports.scopeOf(context);
                if (scope.range.to === 'default') return atDefaults;
                return written(
                    await ports.applyPreset(scope, name, show === true),
                    holdsApplied(await named(scope, name)),
                );
            },
            'presets.upstream.import': async (context, { kind, name, file, on = true }) => {
                const scope = await ports.scopeOf(context);
                if (on && scope.range.to === 'default') return atDefaults;
                const before = await named(scope, name);
                const imported = await ports.importUpstream(context.user, kind, name, file);
                if ('refused' in imported) return { rejected: imported.refused };
                const applied = holdsApplied(before) || holdsApplied(await named(scope, name));
                const done = written(on ? await ports.applyPreset(scope, name, true) : null, applied);
                return imported.warnings.length > 0 ? { ...done, outcome: { warnings: imported.warnings } } : done;
            },
            'presets.upstream.export': async (context, { kinds }) => ({
                changed: [],
                outcome: await ports.exportUpstream(await ports.scopeOf(context), kinds),
            }),
        },
    });
}
