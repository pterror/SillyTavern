/** @jsxImportSource @st/kit */
import { createMemo, createSignal } from 'solid-js';
import { sha256 } from 'js-sha256';
import { Button, Dialog, Field, For, Link, Note, Row, Select, Show, Stack, TextEditor, TextField } from '@st/kit';
import type { View } from '@st/kit';
import type { AppNotices } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Post } from './http.ts';

// What single backends offer beside their settings, as commands of the Connection page.

export type Ask = <A>(draw: (answer: (value: A) => void) => View) => Promise<A>;

export type ConnectionPorts = {
    post: Post;
    notices: AppNotices;
    ask: Ask;
    /** The value of `setting` for the window; undefined until read. */
    value: (setting: string) => unknown;
    /** Resolves to whether the server took it. */
    setValue: (setting: string, value: unknown) => Promise<boolean>;
    refresh: () => Promise<boolean>;
    /** The connected backend's name, '' if none. */
    backend: () => string;
    /** What the connected backend answered the last check with; null if there is none. */
    answer: () => unknown;
};

type Stream = { read(): Promise<{ done: boolean; value?: Uint8Array }> };
type StreamEvent = { content?: string; index?: number; control?: { warnings?: unknown; error?: unknown } };
type CompactStream = {
    CompactStreamDecoder: new () => { push(chunk: Uint8Array): StreamEvent[]; flush(): StreamEvent[] };
    ResumableCompactStreamReader: new (
        response: Response,
        resume: string,
        headers: () => Record<string, string>,
    ) => Stream;
};

const messageOf = (body: unknown): string => {
    const answer = body as { error?: unknown; message?: unknown; response?: unknown } | null;
    const error = answer?.error as { message?: unknown; code?: unknown } | string | undefined;
    const said = typeof error === 'string' ? error : (error?.message ?? error?.code);
    return String(said ?? answer?.message ?? answer?.response ?? 'Unknown error');
};

/**
 * A reply of the connected backend to `prompt` alone, which the server formats for it. Rejects with the backend's
 * words.
 */
export async function replyTo(
    prompt: string,
    post: Post,
    headers: () => Record<string, string>,
    warned: (warnings: unknown) => void = () => {},
): Promise<string> {
    const response = await post('/api/generation/raw', {
        prompt,
        system_prompt: '',
        prefill: '',
        instruct: true,
        quiet_to_loud: false,
    });
    if (response.ok && response.headers.get('X-ST-Stream-Format') === 'compact-v1') {
        // The server's own decoder of its stream format.
        const { CompactStreamDecoder, ResumableCompactStreamReader } = (await import(
            /* @vite-ignore */ `${'/scripts/llamacpp-compact-stream.js'}`
        )) as CompactStream;
        const reader = new ResumableCompactStreamReader(response, '/api/generation/generate/resume', headers);
        const decoder = new CompactStreamDecoder();
        let reply = '';
        let index = 0;
        for (;;) {
            const { done, value } = await reader.read();
            const events = done ? decoder.flush() : value === undefined ? [] : decoder.push(value);
            for (const event of events) {
                if (event.index !== undefined) index = event.index;
                // Choices after the first are other versions of the reply.
                else if (event.content !== undefined && index === 0) reply += event.content;
                else if (event.control?.warnings !== undefined) warned(event.control.warnings);
                else if (event.control?.error !== undefined) throw new Error(messageOf(event.control));
            }
            if (done) return reply;
        }
    }
    const answer = (await response.json().catch(() => ({ error: response.statusText }))) as {
        error?: unknown;
        generated?: { text?: string };
        warnings?: unknown;
    };
    if (!response.ok || answer.error !== undefined) throw new Error(messageOf(answer));
    warned(answer.warnings);
    return answer.generated?.text ?? '';
}

export async function sendTestMessage(
    { post, notices }: ConnectionPorts,
    headers: () => Record<string, string>,
): Promise<void> {
    try {
        const warned = (warnings: unknown) => {
            for (const warning of Array.isArray(warnings) ? (warnings as { message?: unknown }[]) : [])
                if (typeof warning.message === 'string')
                    notices.show({ tone: 'warning', text: text`${warning.message as Data}` });
        };
        if ((await replyTo('Hi', post, headers, warned)) === '') throw new Error('No reply');
        notices.show({ tone: 'ok', text: text`The connection works: a reply came.` });
    } catch (error) {
        notices.failed(
            text`No reply came. Check the connection settings and the API key. ${(error instanceof Error ? error.message : '') as Data}`,
        );
    }
}

function OllamaDownload(props: { onAnswer: (name: string | null) => void }): View {
    const [name, setName] = createSignal('');
    const confirm = () => {
        props.onAnswer(name().trim() === '' ? null : name().trim());
    };
    return (
        <Dialog
            title={text`Download an Ollama Model`}
            onClose={() => props.onAnswer(null)}
            actions={
                <>
                    <Button label={text`Download`} tone="primary" onPress={confirm} />
                    <Button label={text`Cancel`} onPress={() => props.onAnswer(null)} />
                </>
            }
        >
            <Stack>
                <Field label={text`Model tag`}>
                    <TextField
                        value={name()}
                        placeholder={text`${'llama2:latest' as Data}`}
                        onChange={(typed) => void setName(typed)}
                        onType={(typed) => void setName(typed)}
                        onConfirm={confirm}
                    />
                </Field>
                <Link label={text`Library`} url="https://ollama.ai/library" />
            </Stack>
        </Dialog>
    );
}

export async function downloadOllamaModel({ ask, post, notices, refresh }: ConnectionPorts): Promise<void> {
    const name = await ask<string | null>((answer) => <OllamaDownload onAnswer={answer} />);
    if (name === null) return;
    const close = notices.show({
        tone: 'info',
        lasting: true,
        text: text`Downloading ${name as Data}. This may take a while.`,
    });
    try {
        const response = await post('/api/backends/text-completions/ollama/download', { name });
        if (!response.ok) throw new Error(response.statusText);
        notices.show({ tone: 'ok', text: text`Downloaded ${name as Data}.` });
        await refresh();
    } catch {
        notices.failed(text`The Ollama model was not downloaded.`);
    } finally {
        close();
    }
}

type TabbyDownload = {
    repo: string;
    revision: string;
    folder: string;
    token: string;
    include: string;
    exclude: string;
};

function TabbyDownloader(props: { onAnswer: (download: TabbyDownload | null) => void }): View {
    const [download, setDownload] = createSignal<TabbyDownload>({
        repo: '',
        revision: '',
        folder: '',
        token: '',
        include: '',
        exclude: '',
    });
    const [wrong, setWrong] = createSignal<Text | null>(null);
    const field = (key: keyof TabbyDownload) => ({
        value: download()[key],
        onChange: (typed: string) => void setDownload({ ...download(), [key]: typed }),
        onType: (typed: string) => void setDownload({ ...download(), [key]: typed }),
    });
    const confirm = () => {
        if (download().repo.trim().split('/').length !== 2) {
            setWrong(text`A HuggingFace repo ID is written Author/Name.`);
            return;
        }
        props.onAnswer(download());
    };
    return (
        <Dialog
            title={text`Download a Model into TabbyAPI`}
            onClose={() => props.onAnswer(null)}
            actions={
                <>
                    <Button label={text`Download`} tone="primary" onPress={confirm} />
                    <Button label={text`Cancel`} onPress={() => props.onAnswer(null)} />
                </>
            }
        >
            <Stack>
                <Note text={text`Downloads a HuggingFace model with TabbyAPI. This needs an admin key.`} />
                <Link label={text`About the downloader`} url="https://github.com/theroyallab/async-hf-downloader" />
                <Field label={text`Repo ID`}>
                    <TextField placeholder={text`${'turboderp/Llama-3-8B-exl2' as Data}`} {...field('repo')} />
                </Field>
                <Show when={wrong()}>{(why) => <Note text={why()} />}</Show>
                <Note text={text`The rest may be left empty.`} />
                <Field label={text`Revision`}>
                    <TextField placeholder={text`${'6.0bpw' as Data}`} {...field('revision')} />
                </Field>
                <Field label={text`Output Folder Name`}>
                    <TextField {...field('folder')} />
                </Field>
                <Field label={text`HF Token`}>
                    <TextField kind="secret" {...field('token')} />
                </Field>
                <Field label={text`Include Patterns`}>
                    <TextEditor
                        placeholder={text`Glob patterns of files to download, one per line.`}
                        {...field('include')}
                    />
                </Field>
                <Field label={text`Exclude Patterns`}>
                    <TextEditor
                        placeholder={text`Glob patterns of files to leave out, one per line.`}
                        {...field('exclude')}
                    />
                </Field>
            </Stack>
        </Dialog>
    );
}

export async function downloadTabbyModel({ ask, post, notices }: ConnectionPorts): Promise<void> {
    const download = await ask<TabbyDownload | null>((answer) => <TabbyDownloader onAnswer={answer} />);
    if (download === null) return;
    const given = (value: string) => (value.trim() === '' ? undefined : value.trim());
    const patterns = (value: string) => (value.trim() === '' ? undefined : value.trim().split('\n'));
    const close = notices.show({
        tone: 'info',
        lasting: true,
        text: text`Downloading. The Tabby console reports the progress.`,
    });
    try {
        const response = await post('/api/backends/text-completions/tabby/download', {
            repo_id: download.repo.trim(),
            folder_name: given(download.folder),
            revision: given(download.revision),
            token: given(download.token),
            include: patterns(download.include),
            exclude: patterns(download.exclude),
        });
        if (response.status === 403) {
            notices.failed(text`The key may not download. Use an admin key.`);
            return;
        }
        if (!response.ok) throw new Error(response.statusText);
        notices.show({ tone: 'ok', text: text`The download is complete.` });
    } catch {
        notices.failed(text`The HuggingFace model was not downloaded into TabbyAPI.`);
    } finally {
        close();
    }
}

/** `created`: in seconds. */
type FeatherlessModel = { id: string; model_class?: string; context_length?: number; created?: number };

const MODEL = 'connection/model';
const SHOWN = 100;
const ORDERS: Record<string, (a: FeatherlessModel, b: FeatherlessModel) => number> = {
    asc: (a, b) => a.id.localeCompare(b.id),
    desc: (a, b) => b.id.localeCompare(a.id),
    date_asc: (a, b) => (a.created ?? 0) - (b.created ?? 0),
    date_desc: (a, b) => (b.created ?? 0) - (a.created ?? 0),
};

/** The ids of Featherless's popular (`Top`) or newest (`New`) models. */
async function featherlessIds(category: string): Promise<Set<string>> {
    const url =
        category === 'Top'
            ? 'https://api.featherless.ai/feather/popular'
            : 'https://api.featherless.ai/feather/models?sort=-created_at&perPage=20';
    // oxlint-disable-next-line no-restricted-globals -- Featherless's own lists, which the server doesn't pass on
    const data = (await (await fetch(url)).json()) as { popular?: unknown; items?: unknown };
    const list = category === 'Top' ? data.popular : data.items;
    return new Set((Array.isArray(list) ? (list as { id: string }[]) : []).map((entry) => entry.id));
}

function FeatherlessBrowser(props: {
    models: readonly FeatherlessModel[];
    current: unknown;
    onChoose: (id: string) => Promise<void>;
    onClose: () => void;
}): View {
    const [search, setSearch] = createSignal('');
    const [category, setCategory] = createSignal('All');
    const [modelClass, setModelClass] = createSignal('');
    const [order, setOrder] = createSignal('asc');
    const [among, setAmong] = createSignal<Set<string> | null>(null);
    const classes = [
        ...new Set(props.models.flatMap((model) => (model.model_class === undefined ? [] : [model.model_class]))),
    ];
    const found = createMemo(() =>
        props.models
            .filter(
                (model) =>
                    model.id.toLowerCase().includes(search().toLowerCase()) &&
                    (modelClass() === '' || model.model_class === modelClass()) &&
                    (among()?.has(model.id) ?? true),
            )
            .toSorted(ORDERS[order()]),
    );
    const choose = async (next: string) => {
        setCategory(next);
        setAmong(next === 'All' ? null : await featherlessIds(next).catch(() => null));
    };
    return (
        <Dialog
            title={text`Featherless Models`}
            onClose={props.onClose}
            actions={<Button label={text`Close`} onPress={props.onClose} />}
        >
            <Stack>
                <Row>
                    <TextField
                        kind="search"
                        label={text`Search`}
                        value={search()}
                        onChange={(typed) => void setSearch(typed)}
                        onType={(typed) => void setSearch(typed)}
                    />
                    <Field label={text`Category`}>
                        <Select
                            value={category()}
                            options={[
                                { value: 'All', label: text`All` },
                                { value: 'Top', label: text`Top` },
                                { value: 'New', label: text`New` },
                            ]}
                            onChange={choose}
                        />
                    </Field>
                    <Field label={text`Class`}>
                        <Select
                            value={modelClass()}
                            options={[
                                { value: '', label: text`All classes` },
                                ...classes.toSorted().map((name) => ({ value: name, label: text`${name as Data}` })),
                            ]}
                            onChange={(next) => void setModelClass(next)}
                        />
                    </Field>
                    <Field label={text`Order`}>
                        <Select
                            value={order()}
                            options={[
                                { value: 'asc', label: text`A-Z` },
                                { value: 'desc', label: text`Z-A` },
                                { value: 'date_desc', label: text`Newest` },
                                { value: 'date_asc', label: text`Oldest` },
                            ]}
                            onChange={(next) => void setOrder(next)}
                        />
                    </Field>
                </Row>
                <For each={found().slice(0, SHOWN)}>
                    {(model) => (
                        <Row>
                            <Button
                                label={text`${model.id as Data}`}
                                tone={model.id === props.current ? 'primary' : 'normal'}
                                onPress={() => props.onChoose(model.id)}
                            />
                            {text`Class: ${(model.model_class ?? 'N/A') as Data} | Context Length: ${String(model.context_length ?? '?') as Data} | Added On: ${(model.created === undefined ? '?' : new Date(model.created * 1000).toLocaleDateString()) as Data}`}
                        </Row>
                    )}
                </For>
                <Show when={found().length > SHOWN}>
                    <Note text={text`${found().length - SHOWN} more; search to narrow them.`} />
                </Show>
            </Stack>
        </Dialog>
    );
}

export async function browseFeatherlessModels(ports: ConnectionPorts): Promise<void> {
    const { ask, notices, value, setValue } = ports;
    const answer = ports.backend() === 'featherless' ? ports.answer() : null;
    const data = (answer as { body?: { data?: unknown } } | null)?.body?.data;
    const models = (Array.isArray(data) ? (data as (FeatherlessModel | null)[]) : []).filter(
        (model): model is FeatherlessModel => typeof model?.id === 'string',
    );
    if (models.length === 0) {
        notices.show({
            tone: 'info',
            text: text`Connect to Featherless first: its model list comes with the connection check.`,
        });
        return;
    }
    await ask<null>((close) => (
        <FeatherlessBrowser
            models={models}
            current={value(MODEL)}
            onChoose={async (id) => {
                if (!(await setValue(MODEL, id))) throw text`The model was not set.`;
                close(null);
            }}
            onClose={() => close(null)}
        />
    ));
}

// Getting an OpenRouter API key by its login (OAuth with PKCE).

const OPENROUTER = 'api_key_openrouter';
/** Kept for the trip to OpenRouter and back, which is in this browser tab. */
const VERIFIER = 'openrouter_code_verifier';

// oxlint-disable-next-line no-restricted-globals -- the trip leaves the page and comes back to the same browser tab
const trip = (): Storage => sessionStorage;

function Confirm(props: { title: Text; body: Text; yes: Text; onAnswer: (yes: boolean) => void }): View {
    return (
        <Dialog
            title={props.title}
            onClose={() => props.onAnswer(false)}
            actions={
                <>
                    <Button label={props.yes} tone="primary" onPress={() => props.onAnswer(true)} />
                    <Button label={text`Cancel`} onPress={() => props.onAnswer(false)} />
                </>
            }
        >
            <Note text={props.body} />
        </Dialog>
    );
}

/** Sends the user to OpenRouter to authorize; `takeOpenRouterKey` has the answer when they come back. */
export async function authorizeOpenRouter({ ask, post }: ConnectionPorts): Promise<void> {
    const response = await post('/api/secrets/read').catch(() => null);
    const stored = response?.ok === true ? ((await response.json()) as Record<string, unknown>) : null;
    if (stored !== null && OPENROUTER in stored) {
        const again = await ask<boolean>((answer) => (
            <Confirm
                title={text`An OpenRouter Key Exists`}
                body={text`Get a new OpenRouter key? The one you have is not deleted.`}
                yes={text`Get a Key`}
                onAnswer={answer}
            />
        ));
        if (!again) return;
    }
    const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
        byte.toString(16).padStart(2, '0'),
    ).join('');
    trip().setItem(VERIFIER, verifier);
    // js-sha256: `crypto.subtle` is absent where the page isn't served over HTTPS or from this machine.
    const challenge = btoa(String.fromCharCode(...sha256.array(new TextEncoder().encode(verifier))))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const back = new URL('/callback/openrouter', location.origin).toString();
    location.href = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(back)}&code_challenge=${challenge}&code_challenge_method=S256`;
}

/**
 * If the address has OpenRouter's authorization code, exchanges it for an API key, stores the key and makes it the
 * connection's.
 */
export async function takeOpenRouterKey({ post, notices, setValue }: ConnectionPorts): Promise<void> {
    const params = new URLSearchParams(location.search);
    const verifier = trip().getItem(VERIFIER);
    // A verifier of a trip that never came back is dropped too.
    trip().removeItem(VERIFIER);
    if (params.get('source') !== 'openrouter') return;
    try {
        const code = new URLSearchParams(params.get('query') ?? '').get('code');
        if (code === null || verifier === null) throw new Error('no code or verifier');
        // oxlint-disable-next-line no-restricted-globals -- OpenRouter's own exchange, which the server has no part in
        const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        });
        const key = response.ok ? ((await response.json()) as { key?: unknown }).key : undefined;
        if (typeof key !== 'string') throw new Error('no key');
        const written = await post('/api/secrets/write', { key: OPENROUTER, value: key });
        const id = written.ok ? ((await written.json()) as { id?: unknown }).id : undefined;
        if (typeof id !== 'string' || !(await setValue('connection/secret', id))) throw new Error('not stored');
        notices.show({ tone: 'ok', text: text`The OpenRouter key is saved.` });
    } catch (error) {
        console.error('OpenRouter authorization failed:', error);
        notices.failed(text`The OpenRouter key could not be verified. Try again.`);
    } finally {
        history.replaceState({}, '', location.pathname);
    }
}
