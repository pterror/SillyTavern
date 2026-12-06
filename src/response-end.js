/**
 * Calls `fn` once, when the response has finished or its client went away before it did. A client going away
 * mid-response is told by the socket closing: Bun's ServerResponse emits no 'close' then (Node's does).
 * @param {import('node:http').ServerResponse} response
 * @param {() => void} fn
 */
export function onResponseEnd(response, fn) {
    const socket = response.socket;
    let called = false;
    const end = () => {
        if (called) return;
        called = true;
        socket?.off('close', end);
        response.off('finish', end);
        response.off('close', end);
        fn();
    };
    if (!socket || socket.destroyed) {
        queueMicrotask(end);
        return;
    }
    socket.once('close', end);
    response.once('finish', end);
    response.once('close', end);
}
