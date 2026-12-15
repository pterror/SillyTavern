import http from 'node:http';

/**
 * Each request is logged with its URL, body and `authorization` header.
 * @param {{ model?: string, reply?: string, reasoning?: string, models?: object[] }} [options] `reasoning` is answered as the
 *   reply's `reasoning_content`
 * @returns {Promise<{ url: string, log: { url: string, body: any, authorization?: string }[], close: () => Promise<void> }>}
 */
export function startOpenAICompat({ model = 'mock-chat-model', reply = 'Mock reply.', reasoning = '', models = [{ id: model, object: 'model' }] } = {}) {
    const thought = reasoning ? { reasoning_content: reasoning } : {};
    /** @type {{ url: string, body: any, authorization?: string }[]} */
    const log = [];
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
            let body = {};
            try { body = JSON.parse(raw || '{}'); } catch { /* not JSON */ }
            log.push({ url: req.url ?? '', body, authorization: req.headers.authorization });
            const path = (req.url ?? '').split('?')[0];
            if (path.endsWith('/models')) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ object: 'list', data: models }));
            }
            if (path.endsWith('/chat/completions')) {
                if (/** @type {any} */ (body).stream) {
                    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                    res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: { role: 'assistant', ...thought, content: reply }, finish_reason: null }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
                    return res.end('data: [DONE]\n\n');
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', ...thought, content: reply }, finish_reason: 'stop' }] }));
            }
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            resolve({ url: `http://127.0.0.1:${port}/v1`, log, close: () => new Promise(done => server.close(() => done(undefined))) });
        });
    });
}
