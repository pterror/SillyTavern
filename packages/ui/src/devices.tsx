/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Dialog, Field, For, Note, RelativeTime, Row, Select, Show, Stack, Status, TextField } from '@st/kit';
import type { View } from '@st/kit';
import type { AppNotices } from '@st/page/app';
import type { Device as OwnDevice } from '@st/page/device';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { answerOf } from './http.ts';
import type { Post } from './http.ts';

// The browsers the account is used in. Each has its own settings at the device level.

/** `seen`, `deleted`: when, in ms; null for never and for not deleted. */
type Device = { id: string; name: string; mobile: boolean; seen: number | null; deleted: number | null };

export type DevicePorts = {
    all(): Promise<Device[]>;
    register(): Promise<void>;
    change(id: string, to: { name: string } | { deleted: boolean }): Promise<Device[]>;
};

export function devicePorts(post: Post): DevicePorts {
    const ask = async (route: string, body?: unknown) =>
        (await answerOf<{ devices: Device[] }>(await post(`/api/settings/${route}`, body))).devices;
    return {
        all: () => ask('devices'),
        register: async () => void (await ask('devices/register')),
        change: (id, to) => ask('devices/change', { id, ...to }),
    };
}

const failure = (error: unknown): Text => text`${(error instanceof Error ? error.message : String(error)) as Data}`;

/** The account's devices: rename, delete, restore. */
export function DeviceList(props: { ports: DevicePorts; own: OwnDevice; onClose: () => void }): View {
    const [devices, setDevices] = createSignal<readonly Device[] | null>(null);
    const [failed, setFailed] = createSignal<Text | null>(null);
    const [renamed, setRenamed] = createSignal<{ id: string; name: string } | null>(null);
    const own = props.own.id();
    const take = (all: Device[]) =>
        setDevices(
            all.toSorted((a, b) => {
                if ((a.deleted === null) !== (b.deleted === null)) return a.deleted === null ? -1 : 1;
                if ((a.id === own) !== (b.id === own)) return a.id === own ? -1 : 1;
                return (b.seen ?? 0) - (a.seen ?? 0);
            }),
        );
    const change = async (id: string, to: { name: string } | { deleted: boolean }) => {
        try {
            take(await props.ports.change(id, to));
        } catch (error) {
            throw failure(error);
        }
    };
    props.ports.all().then(take, (error: unknown) => setFailed(failure(error)));

    const about = (device: Device): View => {
        const kind = device.mobile ? text`Mobile` : text`Desktop`;
        if (device.deleted !== null)
            return (
                <Row>
                    {text`Deleted`}
                    <RelativeTime at={device.deleted} />
                </Row>
            );
        if (device.id === own) return <Row>{text`This device · ${kind}`}</Row>;
        if (device.seen === null) return <Row>{text`${kind} · never seen`}</Row>;
        return (
            <Row>
                {text`${kind} · last seen`}
                <RelativeTime at={device.seen} />
            </Row>
        );
    };

    return (
        <Dialog
            title={text`Devices`}
            onClose={props.onClose}
            actions={<Button label={text`Close`} onPress={props.onClose} />}
        >
            <Stack>
                <Note text={text`Each browser you use is a device with settings of its own.`} />
                <Show when={failed()}>{(why) => <Status tone="error" text={why()} />}</Show>
                <For each={devices()}>
                    {(device) => (
                        <Row>
                            <Stack>
                                {text`${device.name as Data}`}
                                {about(device)}
                            </Stack>
                            <Show
                                when={device.deleted === null}
                                fallback={
                                    <Button
                                        label={text`Restore`}
                                        onPress={() => change(device.id, { deleted: false })}
                                    />
                                }
                            >
                                <Button
                                    label={text`Rename`}
                                    icon="edit"
                                    onPress={() => void setRenamed({ id: device.id, name: device.name })}
                                />
                                <Button
                                    label={text`Delete`}
                                    icon="delete"
                                    tone="danger"
                                    onPress={() => change(device.id, { deleted: true })}
                                />
                            </Show>
                        </Row>
                    )}
                </For>
                <Show when={renamed()}>
                    {(naming) => {
                        const confirm = async () => {
                            const { id, name } = naming();
                            if (name.trim() !== '') await change(id, { name: name.trim() });
                            setRenamed(null);
                        };
                        return (
                            <Row>
                                <TextField
                                    label={text`Name`}
                                    value={naming().name}
                                    onChange={(name) => void setRenamed({ id: naming().id, name })}
                                    onType={(name) => void setRenamed({ id: naming().id, name })}
                                    onConfirm={() => void confirm()}
                                />
                                <Button label={text`Rename`} tone="primary" onPress={confirm} />
                                <Button label={text`Cancel`} onPress={() => void setRenamed(null)} />
                            </Row>
                        );
                    }}
                </Show>
            </Stack>
        </Dialog>
    );
}

/** Asks whether this browser is one of the account's devices, or a new one. */
function DeviceChoice(props: {
    others: readonly Device[];
    ports: DevicePorts;
    own: OwnDevice;
    known: boolean;
    onClose: () => void;
}): View {
    const [chosen, setChosen] = createSignal(props.others[0]!.id);
    return (
        <Dialog
            title={text`New Device`}
            onClose={props.onClose}
            actions={
                <>
                    <Button
                        label={text`Use Its Settings`}
                        tone="primary"
                        onPress={() => {
                            props.own.use(chosen());
                            location.reload();
                        }}
                    />
                    <Button
                        label={text`New Device`}
                        onPress={async () => {
                            if (props.known) props.own.renew();
                            try {
                                await props.ports.register();
                            } catch (error) {
                                throw failure(error);
                            }
                            props.onClose();
                        }}
                    />
                    <Button label={text`Cancel`} onPress={props.onClose} />
                </>
            }
        >
            <Stack>
                <Note
                    text={text`This browser isn’t one of your devices yet. It can use the settings of one of them.`}
                />
                <Field label={text`Device`}>
                    <Select
                        value={chosen()}
                        options={props.others.map((device) => ({
                            value: device.id,
                            label: text`${device.name as Data}`,
                        }))}
                        onChange={(id) => void setChosen(id)}
                    />
                </Field>
            </Stack>
        </Dialog>
    );
}

/** Where this browser is unknown or deleted among the account's devices and there are others, offers the choice. */
export async function offerDevice(how: {
    ports: DevicePorts;
    own: OwnDevice;
    notices: AppNotices;
    ask: (draw: (answer: (value: null) => void) => View) => Promise<null>;
}): Promise<void> {
    const devices = await how.ports.all();
    const known = devices.find((device) => device.id === how.own.id());
    if (known !== undefined && known.deleted === null) return;
    const others = devices
        .filter((device) => device.deleted === null)
        .toSorted((a, b) => (b.seen ?? 0) - (a.seen ?? 0));
    if (others.length === 0) return;
    const close = how.notices.show({
        tone: 'info',
        lasting: true,
        text: text`This browser isn’t one of your devices yet.`,
        action: {
            label: text`Choose`,
            onPress: () => {
                close();
                void how.ask((answer) => (
                    <DeviceChoice
                        others={others}
                        ports={how.ports}
                        own={how.own}
                        known={known !== undefined}
                        onClose={() => answer(null)}
                    />
                ));
            },
        },
    });
}
