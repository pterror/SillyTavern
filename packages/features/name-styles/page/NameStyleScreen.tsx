/** @jsxImportSource @st/kit */
import { createMemo, createSignal } from 'solid-js';
import {
    Button,
    Card,
    ColorField,
    Dialog,
    Facts,
    Field,
    Inline,
    KeyHighlight,
    NameSample,
    Note,
    Page,
    PictureCrop,
    Picker,
    RangeField,
    Row,
    Section,
    Select,
    Show,
    Stack,
    StyleSample,
    Switch,
    TextEditor,
    TextField,
    Toolbar,
    chooseFiles,
    piece,
    reference,
} from '@st/kit';
import type { Child, Fact, PickerOption, Reference, SelectOption, ToolbarItem } from '@st/kit';
import { useTab } from '@st/page/app';
import type { ActionResult, AppClient } from '@st/page/app';
import { NAME_STYLE_STATES } from '@st/protocol/name-styles';
import type { Declaration, MarkState, MarkStyle, NameStyleState, PictureCrop as Crop } from '@st/protocol/name-styles';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { NAME_STYLE_VIEW } from '../protocol.ts';
import type { EffectiveDeclaration, LevelItem, NameStyleView } from '../protocol.ts';
import {
    CONTROLLED,
    EFFECTS,
    MOTIONS,
    NEUTRAL,
    changeOf,
    cssText,
    declareEffect,
    effects,
    readEffect,
    renderedDeclarations,
    withoutEffect,
} from './effects.ts';
import type { Controls, EffectId, Layer, Motion } from './effects.ts';

type Open = Extract<NameStyleView, { thing: string }>;

type Panel = EffectId | 'css' | 'mark';
const PANELS: readonly Panel[] = [...EFFECTS, 'css', 'mark'];

export const STATE_LABELS: Record<NameStyleState, Text> = {
    rest: text`Normal`,
    messageHover: text`Message hover`,
    wordHover: text`Word hover or focus`,
    selected: text`Selected`,
};

export const EFFECT_LABELS: Record<EffectId, Text> = {
    color: text`Color`,
    glow: text`Glow`,
    outline: text`Outline`,
    shadow: text`Shadow`,
    underline: text`Underline`,
    letters: text`Letters`,
    typeface: text`Font`,
    blur: text`Blur`,
    motion: text`Motion`,
};

const MOTION_LABELS: Record<Motion, Text> = {
    shimmer: text`Shimmer`,
    breathe: text`Breathe`,
    flicker: text`Flicker`,
    drift: text`Drift`,
    float: text`Float`,
};

const MARK_STYLE_OPTIONS: readonly (SelectOption & { value: MarkStyle })[] = [
    { value: 'dotted', label: text`Dotted` },
    { value: 'dashed', label: text`Dashed` },
    { value: 'large-dots', label: text`Large dots` },
    { value: 'none', label: text`None` },
];

const UNDERLINE_OPTIONS: readonly (SelectOption & { value: Controls['underline']['style'] })[] = [
    { value: 'solid', label: text`Solid` },
    { value: 'double', label: text`Double` },
    { value: 'wavy', label: text`Wavy` },
];

const GLYPH_INK = 'currentColor';
// A tool whose effect is off draws its letter faded, as well as being described as off.
const OFF: Declaration = { property: 'opacity', value: '0.45' };
const DEFAULT_CROP: Crop = { x: 0.28, y: 0.12, width: 0.44, height: 0.44 };
const FONT_FILES = '.woff2,.woff,.ttf,.otf';
// Values of the "Applies to" choice that make a shared look and move the effect to it.
const NEW_FOR_WORLD = 'new:world';
const NEW_FOR_ALL = 'new:all';

export function levelLabel(item: LevelItem, thingName: Data): Text {
    switch (item.kind) {
        case 'theme':
            return text`Every name`;
        case 'world':
            return text`Everything in ${item.name}`;
        case 'shared':
            return item.name === null ? text`Deleted shared look` : text`${item.name}`;
        case 'thing':
            return text`Just ${thingName}`;
    }
}

const layerOf = (declarations: readonly EffectiveDeclaration[]): Layer =>
    new Map(declarations.map((d) => [d.property, d.value]));

// Level an effect's controls write to in `state`: the most specific level setting it in that state's own layer, else
// the thing's level.
export function supplierOf(
    id: EffectId,
    state: NameStyleState,
    declarations: readonly EffectiveDeclaration[],
    thingLevel: number,
): number {
    const own = declarations.filter((d) => d.state === state && effects[id].properties.includes(d.property));
    return own.length === 0 ? thingLevel : Math.max(...own.map((d) => d.level));
}

// Declarations for an effect's tool letter: the effect as in effect in `layer`, else its `start` controls.
export function glyphDeclarations(id: EffectId, layer: Layer): Declaration[] {
    const effectSettings = readEffect(id, layer);
    const own =
        effectSettings === null
            ? declareEffect(id, effects[id].start, new Map())
            : declareEffect(id, effectSettings, new Map());
    return id === 'color' ? own : [{ property: 'color', value: GLYPH_INK }, ...own];
}

// Settles once the action is done; a refusal rejects with why, for the control to show.
async function done(sent: Promise<ActionResult>): Promise<void> {
    const result = await sent;
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
}

// `openEntry`: opens world `world`'s entry `entry` in worldbuilding, as pressing its linked name in chat does.
export function NameStyleScreen(props: { openEntry: (world: string, entry: string) => void }) {
    const { client } = useTab();
    const view = client.view<NameStyleView>(NAME_STYLE_VIEW);
    const open = (): Open | null => {
        const now = view();
        return now !== undefined && now.thing !== null ? now : null;
    };
    return (
        <Show
            when={open()}
            fallback={
                <Show when={view()}>
                    <Note
                        text={text`This page shows how a name looks. Open it from an entry in Worlds, with “Look…”.`}
                    />
                </Show>
            }
        >
            {(openView) => <Screen view={openView()} openEntry={props.openEntry} />}
        </Show>
    );
}

// What a panel and its controls share.
type Look = {
    readonly view: () => Open;
    readonly state: () => NameStyleState;
    readonly layer: () => Layer;
    readonly client: AppClient;
    readonly name: () => Data;
};

function Screen(props: { view: Open; openEntry: (world: string, entry: string) => void }) {
    const { client } = useTab();
    const [state, setState] = createSignal<NameStyleState>('rest');
    const [panel, setPanel] = createSignal<Panel | null>(null);
    const panelIds = new Map(PANELS.map((id) => [id, reference()] as const));
    const [draft, setDraft] = createSignal<readonly Declaration[] | null>(null);
    const thingLevel = () => props.view.levels.length - 1;
    const name = () => props.view.named.text;
    const stateDeclarations = () => props.view.effectiveDeclarations[state()];
    const layer = createMemo((): Layer => layerOf(stateDeclarations()));
    const families = createMemo(() => new Map(props.view.fonts.map((f) => [f.id, f.family])));
    const look: Look = { view: () => props.view, state, layer, client, name };

    // Writes in flight; a preview ends once none is.
    let writing = 0;
    const writeEffect = async <K extends EffectId>(id: K, next: Controls[K]) => {
        const at = supplierOf(id, state(), stateDeclarations(), thingLevel());
        const { set, cleared } = changeOf(id, layer(), next);
        const suppliers = new Map(stateDeclarations().map((d) => [d.property, d]));
        const reset = cleared.filter((p) => suppliers.get(p)?.level === at && suppliers.get(p)?.state === state());
        const neutral = cleared.filter((p) => !reset.includes(p)).map((property) => ({ property, value: NEUTRAL }));
        const level = props.view.levels[at]?.level;
        if (!level) return;
        writing++;
        try {
            await done(
                client.send('nameStyles.setDeclarations', { level, state: state(), set: [...neutral, ...set], reset }),
            );
        } finally {
            writing--;
            if (writing === 0) setDraft(null);
        }
    };
    // A slider let go (null) is followed at once by its write, which ends the preview once stored.
    const preview = <K extends EffectId>(id: K, next: Controls[K] | null) => {
        if (next !== null) {
            setDraft(declareEffect(id, next, layer()));
            return;
        }
        void Promise.resolve().then(() => {
            if (writing === 0) setDraft(null);
        });
    };
    const drawnDraft = () => {
        const declarations = draft();
        return declarations === null ? undefined : renderedDeclarations(declarations, families());
    };

    // Turns effect `id` off in this state: the level supplying it drops it, and what another level or state still
    // supplies is made neutral there.
    const turnOff = (id: EffectId) => {
        const at = supplierOf(id, state(), stateDeclarations(), thingLevel());
        const level = props.view.levels[at]?.level;
        if (!level) return;
        const { set, reset } = withoutEffect(id, layer());
        const elsewhere = (property: string) =>
            stateDeclarations().some((d) => d.property === property && (d.level !== at || d.state !== state()));
        return done(
            client.send('nameStyles.setDeclarations', {
                level,
                state: state(),
                set: [...set, ...reset.filter(elsewhere).map((property) => ({ property, value: NEUTRAL }))],
                reset: reset.filter((property) => !elsewhere(property)),
            }),
        );
    };
    const onOff = (id: EffectId) => (on: boolean) => (on ? writeEffect(id, effects[id].start) : turnOff(id));

    const tool = (id: EffectId): ToolbarItem => ({
        id,
        label: EFFECT_LABELS[id],
        description: readEffect(id, layer()) === null ? text`Off` : text`On`,
        sample: (
            <StyleSample
                text={id === 'typeface' ? text`Aa` : text`A`}
                declarations={renderedDeclarations(
                    [...glyphDeclarations(id, layer()), ...(readEffect(id, layer()) === null ? [OFF] : [])],
                    families(),
                )}
            />
        ),
        expanded: panel() === id,
        controls: panelIds.get(id),
        onPress: () => {
            setPanel(panel() === id ? null : id);
        },
    });
    const disclosure = (id: 'css' | 'mark', label: Text): ToolbarItem => ({
        id,
        label,
        expanded: panel() === id,
        controls: panelIds.get(id),
        onPress: () => {
            setPanel(panel() === id ? null : id);
        },
    });
    const tools = (): ToolbarItem[] => [
        ...EFFECTS.map(tool),
        disclosure('css', text`CSS`),
        disclosure('mark', text`Key highlight`),
    ];

    const stateOptions = (): SelectOption[] =>
        NAME_STYLE_STATES.map((each) => ({
            value: each,
            label: STATE_LABELS[each],
            sample: <NameSample name={name()} thing={props.view.thing} state={each} />,
        }));

    return (
        <Page title={text`${name()}`}>
            <Stack>
                <NameSample
                    name={name()}
                    thing={props.view.thing}
                    state={state()}
                    declarations={drawnDraft()}
                    picture={pictureUrl(props.view)}
                />
                <Select
                    label={text`State`}
                    value={state()}
                    options={stateOptions()}
                    onChange={(next) => {
                        setDraft(null);
                        setState(next as NameStyleState);
                    }}
                />
                <NoteField look={look} />
                <SharedLooks look={look} />
                <Toolbar label={text`Name look: ${STATE_LABELS[state()]}`} items={tools()} />
                <Show when={panel()}>
                    {(shown) => (
                        <PanelOf
                            panel={shown()}
                            id={panelIds.get(shown())}
                            look={look}
                            onPreview={preview}
                            onWrite={writeEffect}
                            onSwitch={onOff}
                        />
                    )}
                </Show>
                <PictureSection look={look} />
                <Section title={text`Where it shows`}>
                    <Facts
                        facts={places(
                            props.view,
                            readEffect('motion', layer()) !== null,
                            {
                                open: () => panel() === 'mark',
                                panel: panelIds.get('mark'),
                                onPress: () => setPanel(panel() === 'mark' ? null : 'mark'),
                            },
                            props.openEntry,
                        )}
                    />
                </Section>
            </Stack>
        </Page>
    );
}

// The picture beside the name: the thing's own, else the style's image.
const pictureUrl = (view: Open): string | null => view.picture.own ?? view.picture.image;

const KIND_LABELS: Record<Open['kind'], Text> = {
    entry: text`Entry`,
    world: text`World`,
    character: text`Character`,
    bookmark: text`Bookmark`,
    tag: text`Tag`,
    history: text`Group`,
};

// The name where it is drawn, as stored; `moving`: its style has motion, so it is also shown still. `mark`: the key
// highlight panel, which the sentence's mark opens as a mark in chat opens what it marks. The sentence's name is a link
// exactly when chat's would be: chat links the names of entries.
function places(
    view: Open,
    moving: boolean,
    mark: { open: () => boolean; panel: Reference | undefined; onPress: () => void },
    openEntry: (world: string, entry: string) => void,
): Fact[] {
    const name = view.named.text;
    const sample = (picture: boolean): Child => (
        <NameSample name={name} thing={view.thing} picture={picture ? pictureUrl(view) : undefined} />
    );
    const world = view.levels.find((each) => each.kind === 'world');
    const where = view.kind === 'entry' && world?.kind === 'world' ? text`${world.name}` : KIND_LABELS[view.kind];
    const entryWorld = view.kind === 'entry' ? view.world : null;
    const linked = (
        <NameSample
            name={name}
            thing={view.thing}
            picture={pictureUrl(view)}
            onOpen={entryWorld === null ? undefined : () => openEntry(entryWorld, view.thing)}
        />
    );
    return [
        {
            label: text`In a message`,
            value: (
                <Inline>
                    {text`Then we go to ${piece(<KeyHighlight>{linked}</KeyHighlight>)}. She still has my ${piece(
                        <KeyHighlight expanded={mark.open()} controls={mark.panel} onPress={mark.onPress}>
                            {text`ledger`}
                        </KeyHighlight>,
                    )} page.`}
                </Inline>
            ),
        },
        { label: text`As a message’s name`, value: sample(true) },
        { label: text`In a list`, value: sample(false) },
        { label: text`On a card`, value: <Card picture={pictureUrl(view)} title={sample(false)} meta={where} /> },
        ...(moving
            ? [{ label: text`With reduced motion`, value: <NameSample name={name} thing={view.thing} still /> }]
            : []),
    ];
}

function NoteField(props: { look: Look }) {
    const view = () => props.look.view();
    const note = () => view().placement.note?.value ?? '';
    return (
        <TextField
            label={text`Note above the name`}
            value={note()}
            onChange={(typed) => {
                const next = typed.trim();
                if (next === note()) return;
                return done(
                    props.look.client.send('nameStyles.setNote', {
                        level: { thing: view().thing },
                        note: next === '' ? null : next,
                    }),
                );
            }}
        />
    );
}

function SharedLooks(props: { look: Look }) {
    const view = () => props.look.view();
    const client = props.look.client;
    const at = (world: string | null) => (world === null ? text`All worlds` : text`This world`);
    // This world's looks, then those of all worlds: a group's options are given together.
    const options = (): PickerOption[] => {
        const used = view().uses.map((each) => ({
            id: each.id,
            world: each.world,
            label: each.name === null ? text`Deleted shared look` : text`${each.name}`,
        }));
        const offered = view()
            .available.filter((item) => !view().uses.some((each) => each.id === item.id))
            .map((item) => ({ id: item.id, world: item.world, label: text`${item.name}` }));
        return [...used, ...offered]
            .sort((a, b) => Number(a.world === null) - Number(b.world === null))
            .map(({ id, world, label }) => ({ id, label, group: at(world) }));
    };
    const change = async (next: readonly string[]) => {
        const now = view().uses.map((each) => each.id);
        const thing = view().thing;
        for (const id of now)
            if (!next.includes(id)) await done(client.send('nameStyles.stopUsing', { thing, shared: id }));
        for (const id of next)
            if (!now.includes(id)) await done(client.send('nameStyles.use', { thing, shared: id, before: null }));
    };
    return (
        <Picker
            label={text`Shared looks`}
            multiple
            options={options()}
            value={view().uses.map((each) => each.id)}
            placeholder={text`Search or name a new shared look`}
            onChange={change}
            onTyped={(name) =>
                done(client.send('nameStyles.makeShared', { name, world: view().world, usedBy: view().thing }))
            }
        />
    );
}

function PanelOf(props: {
    panel: Panel;
    id: Reference | undefined;
    look: Look;
    onPreview: <K extends EffectId>(id: K, next: Controls[K] | null) => void;
    onWrite: <K extends EffectId>(id: K, next: Controls[K]) => Promise<void>;
    onSwitch: (id: EffectId) => (on: boolean) => Promise<void> | undefined;
}) {
    const stateLabel = () => STATE_LABELS[props.look.state()];
    return (
        <Show
            when={props.panel !== 'css' && props.panel !== 'mark' ? (props.panel as EffectId) : undefined}
            fallback={
                props.panel === 'css' ? (
                    <Section id={props.id} title={text`CSS · ${stateLabel()}`}>
                        <CssPanel look={props.look} />
                    </Section>
                ) : (
                    <Section id={props.id} title={text`Key highlight · ${stateLabel()}`}>
                        <MarkPanel look={props.look} />
                    </Section>
                )
            }
        >
            {(id) => (
                <Section id={props.id} title={text`${EFFECT_LABELS[id()]} · ${stateLabel()}`}>
                    <EffectPanel
                        id={id()}
                        look={props.look}
                        onPreview={props.onPreview}
                        onWrite={props.onWrite}
                        onSwitch={props.onSwitch(id())}
                    />
                </Section>
            )}
        </Show>
    );
}

function EffectPanel(props: {
    id: EffectId;
    look: Look;
    onPreview: <K extends EffectId>(id: K, next: Controls[K] | null) => void;
    onWrite: <K extends EffectId>(id: K, next: Controls[K]) => Promise<void>;
    onSwitch: (on: boolean) => Promise<void> | undefined;
}) {
    const view = () => props.look.view();
    const state = () => props.look.state();
    const client = props.look.client;
    const at = () => supplierOf(props.id, state(), view().effectiveDeclarations[state()], view().levels.length - 1);
    const [naming, setNaming] = createSignal<((name: string | null) => void) | null>(null);
    const askName = () => new Promise<string | null>((resolve) => setNaming(() => resolve));

    const moveTo = async (value: string) => {
        const from = view().levels[at()]?.level;
        if (!from) return;
        const properties = [...effects[props.id].properties].filter((p) =>
            view().effectiveDeclarations[state()].some((d) => d.property === p),
        );
        if (properties.length === 0) return;
        const what = { state: state(), properties };
        const thing = view().thing;
        if (value === NEW_FOR_WORLD || value === NEW_FOR_ALL) {
            const name = await askName();
            if (name === null) return;
            const world = value === NEW_FOR_WORLD ? view().world : null;
            return done(client.send('nameStyles.applyTo', { thing, what, from, to: { newShared: { name, world } } }));
        }
        const to = view().levels[Number(value)]?.level;
        if (to) return done(client.send('nameStyles.applyTo', { thing, what, from, to }));
    };
    const reset = () => {
        const level = view().levels[at()]?.level;
        if (!level) return;
        const { set, reset } = withoutEffect(props.id, props.look.layer());
        return done(client.send('nameStyles.setDeclarations', { level, state: state(), set, reset }));
    };
    const levelOptions = (): SelectOption[] => [
        ...view().levels.map((item, i) => ({ value: String(i), label: levelLabel(item, props.look.name()) })),
        ...(view().world === null ? [] : [{ value: NEW_FOR_WORLD, label: text`New shared look for this world…` }]),
        { value: NEW_FOR_ALL, label: text`New shared look for all worlds…` },
    ];
    return (
        <Stack>
            <Field label={EFFECT_LABELS[props.id]}>
                <Switch value={readEffect(props.id, props.look.layer()) !== null} onChange={props.onSwitch} />
            </Field>
            <Row>
                <Select label={text`Applies to`} value={String(at())} options={levelOptions()} onChange={moveTo} />
                <Button label={text`Reset`} icon="reset" onPress={reset} />
            </Row>
            <EffectControls id={props.id} look={props.look} onPreview={props.onPreview} onWrite={props.onWrite} />
            <Show when={naming()}>
                {(answer) => (
                    <NameDialog
                        onDone={(name) => {
                            const resolve = answer();
                            setNaming(null);
                            resolve(name);
                        }}
                    />
                )}
            </Show>
        </Stack>
    );
}

function NameDialog(props: { onDone: (name: string | null) => void }) {
    const [name, setName] = createSignal('');
    return (
        <Dialog
            title={text`New shared look`}
            onClose={() => props.onDone(null)}
            actions={[
                <Button
                    label={text`Create`}
                    icon="add"
                    tone="primary"
                    disabled={name().trim() === ''}
                    onPress={() => props.onDone(name().trim())}
                />,
                <Button label={text`Cancel`} onPress={() => props.onDone(null)} />,
            ]}
        >
            <TextField
                label={text`Name`}
                value={name()}
                onChange={(typed) => {
                    setName(typed);
                }}
            />
        </Dialog>
    );
}

// The controls of effect `id`, writing and previewing it whole.
function EffectControls(props: {
    id: EffectId;
    look: Look;
    onPreview: <K extends EffectId>(id: K, next: Controls[K] | null) => void;
    onWrite: <K extends EffectId>(id: K, next: Controls[K]) => Promise<void>;
}) {
    const controls = <K extends EffectId>(id: K): Controls[K] =>
        readEffect(id, props.look.layer()) ?? effects[id].start;
    const range = <K extends EffectId>(
        id: K,
        label: Text,
        bounds: { min: number; max: number; step: number },
        get: (now: Controls[K]) => number,
        put: (now: Controls[K], value: number) => Controls[K],
    ): Child => (
        <RangeField
            label={label}
            {...bounds}
            value={get(controls(id))}
            onPreview={(value) => props.onPreview(id, value === null ? null : put(controls(id), value))}
            onChange={(value) => props.onWrite(id, put(controls(id), value))}
        />
    );
    const color = <K extends 'glow' | 'outline' | 'shadow' | 'underline'>(id: K, label: Text): Child => (
        <ColorField
            label={label}
            value={controls(id).color}
            onChange={(value) => props.onWrite(id, { ...controls(id), color: value })}
        />
    );
    const body = (): Child => {
        switch (props.id) {
            case 'color':
                return (
                    <ColorControls
                        controls={() => controls('color')}
                        onPreview={props.onPreview}
                        onWrite={props.onWrite}
                    />
                );
            case 'glow':
                return [
                    color('glow', text`Glow color`),
                    range(
                        'glow',
                        text`Size`,
                        { min: 1, max: 20, step: 1 },
                        (c) => c.size,
                        (c, size) => ({ ...c, size }),
                    ),
                ];
            case 'outline':
                return [
                    color('outline', text`Outline color`),
                    range(
                        'outline',
                        text`Width`,
                        { min: 0.25, max: 3, step: 0.25 },
                        (c) => c.width,
                        (c, width) => ({ ...c, width }),
                    ),
                ];
            case 'shadow':
                return [
                    color('shadow', text`Shadow color`),
                    range(
                        'shadow',
                        text`Distance`,
                        { min: 0, max: 8, step: 1 },
                        (c) => c.distance,
                        (c, distance) => ({ ...c, distance }),
                    ),
                    range(
                        'shadow',
                        text`Softness`,
                        { min: 0, max: 10, step: 1 },
                        (c) => c.softness,
                        (c, softness) => ({ ...c, softness }),
                    ),
                ];
            case 'underline':
                return [
                    <Select
                        label={text`Line`}
                        value={controls('underline').style}
                        options={UNDERLINE_OPTIONS}
                        onChange={(style) =>
                            props.onWrite('underline', {
                                ...controls('underline'),
                                style: style as Controls['underline']['style'],
                            })
                        }
                    />,
                    color('underline', text`Underline color`),
                    range(
                        'underline',
                        text`Thickness`,
                        { min: 1, max: 4, step: 0.5 },
                        (c) => c.thickness,
                        (c, thickness) => ({ ...c, thickness }),
                    ),
                ];
            case 'letters':
                return [
                    range(
                        'letters',
                        text`Spacing`,
                        { min: -0.04, max: 0.3, step: 0.01 },
                        (c) => c.spacing,
                        (c, spacing) => ({ ...c, spacing }),
                    ),
                    range(
                        'letters',
                        text`Weight`,
                        { min: 300, max: 800, step: 100 },
                        (c) => c.weight,
                        (c, weight) => ({ ...c, weight }),
                    ),
                    <Field label={text`Italic`}>
                        <Switch
                            value={controls('letters').italic}
                            onChange={(italic) => props.onWrite('letters', { ...controls('letters'), italic })}
                        />
                    </Field>,
                    <Field label={text`Small caps`}>
                        <Switch
                            value={controls('letters').caps}
                            onChange={(caps) => props.onWrite('letters', { ...controls('letters'), caps })}
                        />
                    </Field>,
                ];
            case 'typeface':
                return (
                    <Typefaces
                        look={props.look}
                        current={controls('typeface')}
                        onPick={(next) => props.onWrite('typeface', next)}
                    />
                );
            case 'blur':
                return range(
                    'blur',
                    text`Amount`,
                    { min: 0.2, max: 2, step: 0.1 },
                    (c) => c.amount,
                    (_, amount) => ({ amount }),
                );
            case 'motion':
                return [
                    <Select
                        label={text`Motion`}
                        value={controls('motion').motion}
                        options={MOTIONS.map((motion) => ({
                            value: motion,
                            label: MOTION_LABELS[motion],
                            sample: (
                                <NameSample
                                    name={props.look.name()}
                                    thing={props.look.view().thing}
                                    declarations={renderedDeclarations(
                                        declareEffect(
                                            'motion',
                                            { motion, seconds: controls('motion').seconds },
                                            new Map(),
                                        ),
                                        new Map(),
                                    )}
                                />
                            ),
                        }))}
                        onChange={(motion) =>
                            props.onWrite('motion', { ...controls('motion'), motion: motion as Motion })
                        }
                    />,
                    range(
                        'motion',
                        text`Speed`,
                        { min: 1, max: 10, step: 0.5 },
                        (c) => 11 - c.seconds,
                        (c, speed) => ({ ...c, seconds: 11 - speed }),
                    ),
                ];
        }
    };
    return <Stack>{body()}</Stack>;
}

function ColorControls(props: {
    controls: () => Controls['color'];
    onPreview: <K extends EffectId>(id: K, next: Controls[K] | null) => void;
    onWrite: <K extends EffectId>(id: K, next: Controls[K]) => Promise<void>;
}) {
    const stops = () => {
        const now = props.controls();
        return now.mode === 'gradient' ? now.stops : [now.color, now.color];
    };
    const angle = () => {
        const now = props.controls();
        return now.mode === 'gradient' ? now.angle : 90;
    };
    const solid = () => props.controls().mode === 'solid';
    const first = () => stops()[0] ?? '#f6cf86';
    const gradient = (next: { angle?: number; stops?: string[] }): Controls['color'] => ({
        mode: 'gradient',
        angle: next.angle ?? angle(),
        stops: next.stops ?? stops(),
    });
    return (
        <Stack>
            <Select
                label={text`Fill`}
                value={solid() ? 'solid' : 'gradient'}
                options={[
                    { value: 'solid', label: text`Solid` },
                    { value: 'gradient', label: text`Gradient` },
                ]}
                onChange={(mode) =>
                    props.onWrite(
                        'color',
                        mode === 'solid'
                            ? { mode: 'solid', color: first() }
                            : gradient({ stops: solid() ? [first(), '#ec8f6f'] : stops() }),
                    )
                }
            />
            <ColorField
                label={solid() ? text`Color` : text`From`}
                value={first()}
                onChange={(value) =>
                    props.onWrite(
                        'color',
                        solid() ? { mode: 'solid', color: value } : gradient({ stops: [value, ...stops().slice(1)] }),
                    )
                }
            />
            <Show when={!solid()}>
                <ColorField
                    label={text`To`}
                    value={stops().at(-1) ?? ''}
                    onChange={(value) => props.onWrite('color', gradient({ stops: [...stops().slice(0, -1), value] }))}
                />
                <RangeField
                    label={text`Angle`}
                    min={0}
                    max={360}
                    step={1}
                    value={angle()}
                    onPreview={(value) => props.onPreview('color', value === null ? null : gradient({ angle: value }))}
                    onChange={(value) => props.onWrite('color', gradient({ angle: value }))}
                />
            </Show>
        </Stack>
    );
}

function Typefaces(props: {
    look: Look;
    current: Controls['typeface'];
    onPick: (next: Controls['typeface']) => Promise<void>;
}) {
    const view = () => props.look.view();
    const options = (): PickerOption[] =>
        view().fonts.map((font) => ({
            id: font.id,
            label: text`${font.name}`,
            group: font.uploaded ? text`This world’s fonts` : text`App fonts`,
        }));
    const addFont = async (world: string) => {
        const [file] = await chooseFiles({ accept: FONT_FILES });
        if (!file) return;
        const name = file.name.replace(/\.[^.]+$/, '');
        return done(props.look.client.send('nameStyles.uploadFont', { world, name }, file));
    };
    return (
        <Row>
            <Picker
                label={text`Font`}
                options={options()}
                value={props.current.font}
                onChange={(id) => {
                    const font = view().fonts.find((each) => each.id === id);
                    if (font) return props.onPick({ font: font.id, uploaded: font.uploaded });
                }}
            />
            <Show when={view().world}>
                {(world) => <Button label={text`Add font…`} icon="add" onPress={() => addFont(world())} />}
            </Show>
        </Row>
    );
}

function CssPanel(props: { look: Look }) {
    const view = () => props.look.view();
    const state = () => props.look.state();
    const own = () => view().own[state()] ?? [];
    const controlled = () => own().filter((d) => CONTROLLED.has(d.property));
    const rest = () => own().filter((d) => !CONTROLLED.has(d.property));
    return (
        <Stack>
            <Note text={levelLabel({ kind: 'thing', level: { thing: view().thing } }, props.look.name())} />
            <TextEditor
                label={text`Generated CSS`}
                syntax="css"
                disabled
                value={cssText(controlled())}
                onChange={() => {}}
            />
            <TextEditor
                label={text`Custom CSS`}
                syntax="css"
                value={cssText(rest())}
                onChange={(css) =>
                    done(
                        props.look.client.send('nameStyles.writeCss', {
                            thing: view().thing,
                            state: state(),
                            css,
                            replaces: rest().map((d) => d.property),
                            newAt: { thing: view().thing },
                        }),
                    )
                }
            />
        </Stack>
    );
}

// Marks have no selected state, so `selected` edits the `wordHover` mark.
const markStateOf = (state: NameStyleState): MarkState => (state === 'selected' ? 'wordHover' : state);

function MarkPanel(props: { look: Look }) {
    const markState = () => markStateOf(props.look.state());
    const mark = () => props.look.view().mark.effectiveMark[markState()];
    const set = (layer: Partial<{ style: MarkStyle | null; color: string | null; opacity: number | null }>) =>
        done(props.look.client.send('nameStyles.setMark', { change: { [markState()]: layer } }));
    return (
        <Stack>
            <Row>
                <Note text={text`For every name, in all worlds.`} />
                <Button
                    label={text`Reset`}
                    icon="reset"
                    onPress={() => set({ style: null, color: null, opacity: null })}
                />
            </Row>
            <Select
                label={text`Line`}
                value={mark().style}
                options={MARK_STYLE_OPTIONS}
                onChange={(style) => set({ style: style as MarkStyle })}
            />
            <ColorField label={text`Highlight color`} value={mark().color} onChange={(color) => set({ color })} />
            <RangeField
                label={text`Opacity`}
                min={0.2}
                max={1}
                step={0.05}
                value={mark().opacity}
                onChange={(opacity) => set({ opacity })}
            />
        </Stack>
    );
}

function PictureSection(props: { look: Look }) {
    const view = () => props.look.view();
    const client = props.look.client;
    const thing = () => ({ thing: view().thing });
    const placed = (side: 'before' | 'after') => view().placement[side]?.value === true;
    const shown = () => view().picture.image ?? view().picture.own;
    const choose = async (): Promise<Upload | null> => {
        const [file] = await chooseFiles({ accept: 'image/*' });
        return file ?? null;
    };
    const upload = async (): Promise<boolean> => {
        const file = await choose();
        if (!file) return false;
        await done(client.send('nameStyles.uploadPicture', thing(), file));
        return true;
    };
    const place = async (side: 'before' | 'after', on: boolean) => {
        if (on && pictureUrl(view()) === null && !(await upload())) return;
        await done(
            client.send('nameStyles.setPicture', {
                level: thing(),
                before: side === 'before' ? on : null,
                after: side === 'after' ? on : null,
            }),
        );
    };
    return (
        <Section title={text`Picture`}>
            <Field label={text`Before the name`}>
                <Switch value={placed('before')} onChange={(on) => place('before', on)} />
            </Field>
            <Field label={text`After the name`}>
                <Switch value={placed('after')} onChange={(on) => place('after', on)} />
            </Field>
            <Show when={placed('before') || placed('after') ? shown() : undefined}>
                {(image) => (
                    <Stack>
                        <Show
                            when={view().picture.crop}
                            fallback={
                                <Button
                                    label={text`Crop`}
                                    icon="crop"
                                    onPress={() =>
                                        done(client.send('nameStyles.cropPicture', { ...thing(), crop: DEFAULT_CROP }))
                                    }
                                />
                            }
                        >
                            {(crop) => (
                                <PictureCrop
                                    label={text`Name picture`}
                                    image={image()}
                                    value={crop()}
                                    onChange={(next) =>
                                        done(client.send('nameStyles.cropPicture', { ...thing(), crop: next }))
                                    }
                                />
                            )}
                        </Show>
                        <Row>
                            <Show when={view().picture.crop !== null || view().picture.image !== null}>
                                <Button
                                    label={text`Full image`}
                                    onPress={() => done(client.send('nameStyles.useOwnPicture', thing()))}
                                />
                            </Show>
                            <Button label={text`Choose image…`} icon="image" onPress={() => upload()} />
                        </Row>
                    </Stack>
                )}
            </Show>
        </Section>
    );
}
