// Types for llamacpp-compact-stream.js: the decoder of the stream format the generation endpoints answer with
// (`X-ST-Stream-Format: compact-v1`; the encoder is src/endpoints/backends/llamacpp-compact-stream.js).

export type StreamEvent = { content?: string; index?: number; control?: { warnings?: unknown; error?: unknown } };

export declare class CompactStreamDecoder {
    push(chunk: Uint8Array): StreamEvent[];
    flush(): StreamEvent[];
}

export declare class ResumableCompactStreamReader {
    /** `resume`: the path that continues a stream that stopped; `headers`: the request headers for it. */
    constructor(response: Response, resume: string, headers: () => Record<string, string>);
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
}
