import crypto from 'node:crypto';

/**
 * Safari doesn't send basic auth credentials when it opens a WebSocket (https://bugs.webkit.org/show_bug.cgi?id=80362).
 * A page gets a ticket with a request that did send them, and opens its connection with it: for one use, within
 * TICKET_MS.
 */
const TICKET_MS = 60_000;

/** The path of a window's connection. */
export const CONNECTION_PATH = '/api/ui/connection';

/** @type {Map<string, number>} ticket -> when it expires, by `performance.now()` */
const tickets = new Map();

export function makeTicket() {
    const now = performance.now();
    for (const [ticket, expires] of tickets) if (expires < now) tickets.delete(ticket);
    const ticket = crypto.randomBytes(32).toString('base64url');
    tickets.set(ticket, now + TICKET_MS);
    return ticket;
}

/**
 * @param {import('express').Request} request
 * @returns {boolean} whether it opens a connection with a valid ticket, which is used up
 */
export function takeTicket(request) {
    if (request.path !== CONNECTION_PATH || request.headers.upgrade?.toLowerCase() !== 'websocket') return false;
    const ticket = request.query.ticket;
    if (typeof ticket !== 'string') return false;
    const expires = tickets.get(ticket);
    return tickets.delete(ticket) && expires !== undefined && expires >= performance.now();
}
