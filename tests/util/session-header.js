/**
 * Adds `X-ST-Session: none` to every `fetch` that doesn't set it. The server refuses requests without the header (the
 * page's getRequestHeaders always sends it, 'none' before the tab has a session), and tests calling routes stand in
 * for the page.
 */
const pageFetch = globalThis.fetch;

globalThis.fetch = (input, init = {}) => {
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('X-ST-Session')) headers.set('X-ST-Session', 'none');
    return pageFetch(input, { ...init, headers });
};
