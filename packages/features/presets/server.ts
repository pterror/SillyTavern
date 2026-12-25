import { defineFeature } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import { actions, VIEW } from './protocol.ts';
import type { AnyPreset, BuiltIn, ImportKind, PresetsView, UpstreamKind } from './protocol.ts';

// The character whose settings the tab reads (its id) and the tab's range of settings levels, as the settings feature resolves them, so a preset applies at the level
// the tab's settings are written to.
export type Scope = ViewContext & { character: string | null; range: { from: string; to: string } };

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
    // Switches the preset on first at the top of the range. `show` also removes that level's statements of the
    // preset's settings, so the preset's values take effect.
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
    // Whether setting `name` declares a token, so a change of its value changes the token settings' view.
    isToken(name: string): boolean;
};

export function presetsFeature(ports: Ports) {
    const atDefaults = { rejected: 'Defaults can’t be changed.' };
    // The settings feature's views that read presets: the settings page's, and, when `tokens` (a token setting's value
    // may have changed), the token settings' (TOKENS_VIEW).
    const written = (refused: string | null, tokens = false) =>
        refused === null
            ? { changed: [VIEW, 'settings', ...(tokens ? ['settings.tokens'] : [])] }
            : { rejected: refused };
    const holdsToken = (preset: AnyPreset | undefined) =>
        preset !== undefined && Object.keys(preset.settings).some((name) => ports.isToken(name));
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
                return written(await ports.removePreset(context.user, name), holdsToken(gone));
            },
            'presets.all.import': async (context, { name, settings, overwrite }) => {
                const scope = await ports.scopeOf(context);
                const before = await named(scope, name);
                if (!overwrite && before !== undefined) return { rejected: 'A preset with that name already exists.' };
                const tokens = holdsToken(before) || Object.keys(settings).some((each) => ports.isToken(each));
                return written(await ports.putPreset(context.user, name, settings), tokens);
            },
            'presets.all.switchOn': async (context, { name, show }) => {
                const scope = await ports.scopeOf(context);
                if (scope.range.to === 'default') return atDefaults;
                return written(
                    await ports.applyPreset(scope, name, show === true),
                    holdsToken(await named(scope, name)),
                );
            },
            'presets.upstream.import': async (context, { kind, name, file, on = true }) => {
                const scope = await ports.scopeOf(context);
                if (on && scope.range.to === 'default') return atDefaults;
                const before = await named(scope, name);
                const imported = await ports.importUpstream(context.user, kind, name, file);
                if ('refused' in imported) return { rejected: imported.refused };
                const tokens = holdsToken(before) || holdsToken(await named(scope, name));
                const done = written(on ? await ports.applyPreset(scope, name, true) : null, tokens);
                return imported.warnings.length > 0 ? { ...done, outcome: { warnings: imported.warnings } } : done;
            },
            'presets.upstream.export': async (context, { kinds }) => ({
                changed: [],
                outcome: await ports.exportUpstream(await ports.scopeOf(context), kinds),
            }),
        },
    });
}
