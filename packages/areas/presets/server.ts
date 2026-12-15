import { defineArea } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { ChatOwner } from '@st/protocol';
import { actions, VIEW } from './protocol.ts';
import type { AnyPreset, PresetsView, UpstreamKind } from './protocol.ts';

// Where a tab reads and writes presets: the tab, the owner of its chat and its range of settings levels, as the
// settings area resolves them, so a preset is applied at the level the tab's settings are written at.
export type Scope = ViewContext & { owner: ChatOwner | null; range: { from: string; to: string } };

// Each write answers why nothing was written, or null.
export type Ports = {
    scopeOf(context: ViewContext): Promise<Scope>;
    all(scope: Scope): Promise<AnyPreset[]>;
    create(scope: Scope, name: string, from: string | null): Promise<string | null>;
    renamePreset(user: User, name: string, to: string): Promise<string | null>;
    removePreset(user: User, name: string): Promise<string | null>;
    // Stores the preset's statements, replacing those of the one with the name.
    putPreset(user: User, name: string, settings: Record<string, unknown>): Promise<string | null>;
    // Switches the preset on at the top of the range, first; `show`: and takes back that level's own statements of
    // the settings the preset states, so its values show.
    applyPreset(scope: Scope, name: string, show: boolean): Promise<string | null>;
    // Writes the file's values into the preset with the name; `warnings`: what of it couldn't be imported.
    importUpstream(
        user: User,
        kind: UpstreamKind,
        name: string,
        file: Record<string, unknown>,
    ): Promise<{ refused: string } | { warnings: string[] }>;
    exportUpstream(
        scope: Scope,
        kinds: UpstreamKind[],
    ): Promise<Partial<Record<UpstreamKind, Record<string, unknown>>>>;
};

export function presetsArea(ports: Ports) {
    const changed = { changed: [VIEW, 'settings'] };
    const atDefaults = { rejected: 'Defaults can’t be changed.' };
    const written = (refused: string | null) => (refused === null ? changed : { rejected: refused });
    return defineArea({
        schemas: actions,
        views: {
            [VIEW]: async (context): Promise<PresetsView> => ({ all: await ports.all(await ports.scopeOf(context)) }),
        },
        followChat: [VIEW],
        actions: {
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
            'presets.all.switchOn': async (context, { name, show }) => {
                const scope = await ports.scopeOf(context);
                if (scope.range.to === 'default') return atDefaults;
                return written(await ports.applyPreset(scope, name, show === true));
            },
            'presets.upstream.import': async (context, { kind, name, file }) => {
                const scope = await ports.scopeOf(context);
                if (scope.range.to === 'default') return atDefaults;
                const imported = await ports.importUpstream(context.user, kind, name, file);
                if ('refused' in imported) return { rejected: imported.refused };
                const done = written(await ports.applyPreset(scope, name, true));
                return imported.warnings.length > 0 ? { ...done, outcome: { warnings: imported.warnings } } : done;
            },
            'presets.upstream.export': async (context, { kinds }) => ({
                changed: [],
                outcome: { files: await ports.exportUpstream(await ports.scopeOf(context), kinds) },
            }),
        },
    });
}
