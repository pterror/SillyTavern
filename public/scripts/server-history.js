import { getRequestHeaders } from './request-headers.js';
import { isValidUrl } from './utils.js';

/**
 * The server history as the server last answered it (/api/settings/servers): each server connected to, by the kind of
 * connection (`label`), with when it last was.
 * @type {Promise<{ label: string, url: string, lastConnection: number }[]> | null}
 */
let servers = null;

/**
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 */
async function serversFrom(path, body = {}) {
    const response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    return (await response.json()).servers;
}

function serverHistory() {
    servers ??= serversFrom('/api/settings/servers').catch((error) => {
        console.error('Could not read the server history', error);
        servers = null;
        return [];
    });
    return servers;
}

/**
 * @param {{ term: string; }} request
 * @param {function} resolve
 * @param {string} serverLabel
 */
async function findServers(request, resolve, serverLabel) {
    const needle = request.term.toLowerCase();
    const result = (await serverHistory()).filter(x => x.label == serverLabel).sort((a, b) => b.lastConnection - a.lastConnection).map(x => x.url).slice(0, 5);
    const hasExactMatch = result.findIndex(x => x.toLowerCase() == needle) !== -1;

    if (request.term && !hasExactMatch) {
        result.unshift(request.term);
    }

    resolve(result);
}

function selectServer(event, ui, serverLabel) {
    // unfocus the input
    $(event.target).val(ui.item.value).trigger('input').trigger('blur');

    $('[data-server-connect]').each(function () {
        const serverLabels = String($(this).data('server-connect')).split(',');

        if (serverLabels.includes(serverLabel)) {
            $(this).trigger('click');
        }
    });
}

function createServerAutocomplete() {
    const inputElement = $(this);
    const serverLabel = inputElement.data('server-history');

    inputElement
        .autocomplete({
            source: (i, o) => findServers(i, o, serverLabel),
            select: (e, u) => selectServer(e, u, serverLabel),
            minLength: 0,
        })
        .on('focus', onInputFocus); // <== show tag list on click
}

function onInputFocus() {
    $(this).autocomplete('search', $(this).val());
}

function onServerConnectClick() {
    const serverLabels = String($(this).data('server-connect')).split(',');

    serverLabels.forEach(serverLabel => {
        const value = String($(`[data-server-history="${serverLabel}"]`).val()).toLowerCase().trim();

        // Don't save empty values or invalid URLs
        if (!value || !isValidUrl(value)) {
            return;
        }

        servers = serversFrom('/api/settings/servers/connected', { label: serverLabel, url: value }).catch((error) => {
            console.error('Could not record the server connected to', error);
            servers = null;
            return [];
        });
    });
}

export function initServerHistory() {
    $('[data-server-history]').each(createServerAutocomplete);
    $(document).on('click', '[data-server-connect]', onServerConnectClick);
}
