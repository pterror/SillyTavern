/** @jsxImportSource @st/kit */
import { createEffect, createSignal } from 'solid-js';
import { Button, DateTime, Dialog, Note, Page, Section, Show, Status, TextEditor, TreeGrid } from '@st/kit';
import type { TreeRow, View } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';

/** A copy of the settings as they were at `date`, in ms. `size` in bytes. */
export type Snapshot = { name: string; date: number; size: number };

export type BackupPorts = {
    /** Has the browser save all of the account's data as one file. Resolves to whether the file has the API keys. */
    download(): Promise<{ withKeys: boolean }>;
    snapshots(): Promise<Snapshot[]>;
    make(): Promise<void>;
    content(name: string): Promise<string>;
    /** Puts the snapshot's settings in place of the present ones and loads the page again. */
    restore(name: string): Promise<void>;
};

/** `headers`: of a request to the server. `account`: whose data it is. Each port rejects with a Text for the user. */
export function backupPorts(headers: () => Record<string, string>, account: string): BackupPorts {
    const post = async (route: string, body: unknown, failed: Text): Promise<Response> => {
        // oxlint-disable-next-line no-restricted-globals -- files, which the connection doesn't carry
        const response = await fetch(route, {
            method: 'POST',
            headers: { ...headers(), 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }).catch(() => {
            throw failed;
        });
        if (response.ok) return response;
        const why = ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error;
        throw typeof why === 'string' ? text`${failed} ${why as Data}` : failed;
    };
    return {
        async download() {
            const failed = text`The backup was not made.`;
            const response = await post('/api/users/backup', { handle: account }, failed);
            const name = /filename="?([^";]+)"?/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement('a');
            link.href = url;
            link.download = name ?? 'backup.zip';
            link.click();
            URL.revokeObjectURL(url);
            const keys = (await (await post('/api/secrets/settings', {}, failed)).json()) as {
                allowKeysExposure?: unknown;
            };
            return { withKeys: keys.allowKeysExposure === true };
        },
        snapshots: async () =>
            (await (
                await post('/api/settings/get-snapshots', {}, text`The snapshots were not read.`)
            ).json()) as Snapshot[],
        async make() {
            await post('/api/settings/make-snapshot', {}, text`The snapshot was not made.`);
        },
        content: async (name) =>
            (await post('/api/settings/load-snapshot', { name }, text`The snapshot was not read.`)).text(),
        async restore(name) {
            await post('/api/settings/restore-snapshot', { name }, text`The snapshot was not restored.`);
            location.reload();
        },
    };
}

const amount = (bytes: number): Text => {
    if (bytes < 1000) return text`${bytes} B`;
    return bytes < 1e6 ? text`${Math.round(bytes / 1000)} KB` : text`${Math.round(bytes / 1e5) / 10} MB`;
};

/** The account's data as one file, and the copies of the settings the server keeps. */
export function Backups(props: { ports: BackupPorts }): View {
    const { active } = useTab();
    const [snapshots, setSnapshots] = createSignal<readonly Snapshot[] | null>(null);
    const [failure, setFailure] = createSignal<Text | null>(null);
    const [told, setTold] = createSignal<Text | null>(null);
    const [opened, setOpened] = createSignal<{ snapshot: Snapshot; content: string } | null>(null);
    const [asked, setAsked] = createSignal<Snapshot | null>(null);

    const reread = async () => {
        try {
            const all = await props.ports.snapshots();
            setSnapshots(all.toSorted((a, b) => b.date - a.date));
            setFailure(null);
        } catch (error) {
            setFailure(error as Text);
        }
    };
    createEffect(active, (isShown) => {
        if (isShown) void reread();
    });

    const found = (name: string) => snapshots()?.find((each) => each.name === name);
    const row = (name: string): TreeRow => {
        const snapshot = found(name);
        if (snapshot === undefined) return { title: text`` };
        return {
            title: text`${snapshot.name as Data}`,
            meta: <DateTime at={snapshot.date} />,
            text: amount(snapshot.size),
        };
    };
    const open = async (snapshot: Snapshot) => {
        const content = await props.ports.content(snapshot.name);
        setOpened({ snapshot, content });
    };
    const ask = (snapshot: Snapshot) => {
        setOpened(null);
        setAsked(snapshot);
    };

    return (
        <Page
            title={text`Backups`}
            status={
                <>
                    <Show when={failure()}>
                        {(why) => (
                            <Status tone="error" text={why()} action={{ label: text`Try again`, onPress: reread }} />
                        )}
                    </Show>
                    <Show when={told()}>
                        {(what) => <Status tone="warning" text={what()} onExpire={() => setTold(null)} />}
                    </Show>
                </>
            }
        >
            <Section title={text`Backup`}>
                <Note text={text`A complete backup of your user data, as one file.`} />
                <Button
                    label={text`Download Backup`}
                    icon="save"
                    onPress={async () => {
                        const { withKeys } = await props.ports.download();
                        setTold(
                            withKeys
                                ? null
                                : text`The backup has no API keys: the server’s configuration keeps them out.`,
                        );
                    }}
                />
            </Section>
            <Section title={text`Settings Snapshots`}>
                <Button
                    label={text`Make a Snapshot`}
                    icon="add"
                    onPress={async () => {
                        await props.ports.make();
                        await reread();
                    }}
                />
                <Show when={snapshots()} fallback={<Note text={text`Loading…`} />}>
                    {(all) => (
                        <Show when={all().length > 0} fallback={<Note text={text`There are no snapshots.`} />}>
                            <TreeGrid
                                label={text`Settings Snapshots`}
                                rows={all().map((snapshot) => snapshot.name)}
                                row={row}
                                onOpen={(name) => {
                                    const snapshot = found(name);
                                    return snapshot === undefined ? undefined : open(snapshot);
                                }}
                                actions={(name) => {
                                    const snapshot = found(name);
                                    if (snapshot === undefined) return [];
                                    return [
                                        { label: text`View`, icon: 'page', onPress: () => open(snapshot) },
                                        { label: text`Restore…`, icon: 'undo', onPress: () => ask(snapshot) },
                                    ];
                                }}
                            />
                        </Show>
                    )}
                </Show>
            </Section>
            <Show when={opened()}>
                {(shown) => (
                    <Dialog
                        title={text`${shown().snapshot.name as Data}`}
                        onClose={() => setOpened(null)}
                        actions={[
                            <Button label={text`Restore…`} icon="undo" onPress={() => ask(shown().snapshot)} />,
                            <Button label={text`Close`} onPress={() => void setOpened(null)} />,
                        ]}
                    >
                        <TextEditor
                            label={text`Settings`}
                            value={shown().content}
                            syntax="json"
                            disabled
                            onChange={() => {}}
                        />
                    </Dialog>
                )}
            </Show>
            <Show when={asked()}>
                {(snapshot) => (
                    <Dialog
                        title={text`Restore Snapshot`}
                        onClose={() => setAsked(null)}
                        actions={[
                            <Button
                                label={text`Restore`}
                                icon="undo"
                                tone="danger"
                                onPress={() => props.ports.restore(snapshot().name)}
                            />,
                            <Button label={text`Cancel`} onPress={() => void setAsked(null)} />,
                        ]}
                    >
                        <Note
                            text={text`Restore the settings from “${snapshot().name as Data}”? The present settings are replaced, and the page loads again.`}
                        />
                    </Dialog>
                )}
            </Show>
        </Page>
    );
}
