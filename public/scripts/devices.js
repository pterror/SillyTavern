import { moment } from '../lib.js';
import { t } from './i18n.js';
import { getRequestHeaders } from './request-headers.js';
import { deviceId, newDevice, useDevice } from './device-id.js';
import { callGenericPopup, Popup, POPUP_TYPE } from './popup.js';
import { renderTemplateAsync } from './templates.js';
import { refreshViewState } from './view-state.js';

/**
 * @typedef {{ id: string, name: string, mobile: boolean, seen: number | null, deleted: number | null }} Device
 */

/**
 * @param {string} route
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<{ current?: string | null, devices: Device[] }>}
 */
async function post(route, body = {}) {
    const response = await fetch(`/api/settings/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : `The devices couldn't be read (${response.status})`);
    return answer;
}

/**
 * @param {number | null} time
 */
function ago(time) {
    return time === null ? t`never` : moment(time).fromNow();
}

/**
 * @param {Device} device
 */
function lastSeen(device) {
    return t`${device.name}, last seen ${ago(device.seen)}`;
}

/**
 * @param {Device} device
 * @param {boolean} current
 */
function subtitleOf(device, current) {
    if (device.deleted !== null) return t`Deleted ${ago(device.deleted)}`;
    const kind = device.mobile ? t`Mobile` : t`Desktop`;
    return current ? t`This device · ${kind}` : t`${kind} · last seen ${ago(device.seen)}`;
}

/**
 * Asks, without waiting for an answer, whether this browser takes another device's settings: when it isn't one of the
 * user's devices and the user has some.
 */
async function askForDevice() {
    const current = deviceId();
    const { devices } = await post('devices');
    const own = devices.find(d => d.id === current);
    if (own && own.deleted === null) return;
    const others = devices.filter(d => d.deleted === null).sort((a, b) => (b.seen ?? 0) - (a.seen ?? 0));
    if (others.length === 0) return;

    const text = t`This browser isn't one of your devices yet.`;
    const toast = toastr.info(text, t`New device`, { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, closeButton: false });
    const choice = $('<select class="text_pole"></select>').append(others.map(d => $('<option></option>').val(d.id).text(lastSeen(d))));
    const close = () => toastr.clear(toast, { force: true });
    const button = (/** @type {string} */ label, /** @type {() => Promise<void>} */ run) => $('<button type="button" class="menu_button"></button>').text(label).on('click', async () => {
        try {
            await run();
            close();
        } catch (error) {
            console.error('The device choice was not made:', error);
            toastr.error(String(error?.message ?? error), t`Device`);
        }
    });
    const message = $('<div class="devicePrompt"></div>').append(
        $('<div></div>').text(text),
        others.length > 1 ? choice : $('<div></div>').text(lastSeen(others[0])),
        button(t`Use its settings`, async () => {
            useDevice(String(others.length > 1 ? choice.val() : others[0].id));
            await refreshViewState();
        }),
        button(t`New device`, async () => {
            if (own) newDevice();
            await post('devices/register');
        }),
        button(t`No`, async () => {}),
    );
    toast.find('.toast-message').empty().append(message);
}

/**
 * The list of the user's devices: rename, delete, restore.
 */
async function openDeviceList() {
    const template = $(await renderTemplateAsync('deviceList'));
    const list = template.find('.deviceListItems');
    /**
     * @param {Device[]} devices
     */
    const render = async (devices) => {
        const current = deviceId();
        const ordered = [...devices].sort((a, b) => Number(a.deleted !== null) - Number(b.deleted !== null)
            || Number(b.id === current) - Number(a.id === current)
            || (b.seen ?? 0) - (a.seen ?? 0));
        const items = [];
        for (const device of ordered) {
            const isCurrent = device.id === current;
            const item = $(await renderTemplateAsync('deviceListItem', { name: device.name, subtitle: subtitleOf(device, isCurrent), current: isCurrent, deleted: device.deleted !== null }));
            const change = async (/** @type {Record<string, unknown>} */ body) => render((await post('devices/change', { id: device.id, ...body })).devices);
            item.find('[data-action="rename-device"]').on('click', async () => {
                const name = await Popup.show.input(t`Rename device`, t`Name:`, device.name);
                if (typeof name === 'string' && name.trim() !== '') await change({ name });
            });
            item.find('[data-action="delete-device"]').on('click', async () => {
                if (await Popup.show.confirm(t`Delete device: ${device.name}`, t`Its settings stop applying until it is restored.`)) await change({ deleted: true });
            });
            item.find('[data-action="restore-device"]').on('click', () => change({ deleted: false }));
            items.push(item);
        }
        list.empty().append(items);
    };
    try {
        await render((await post('devices')).devices);
    } catch (error) {
        console.error('Could not list the devices:', error);
        toastr.error(String(error?.message ?? error), t`Devices`);
        return;
    }
    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true });
}

export function initDevices() {
    document.getElementById('devices_button')?.addEventListener('click', () => void openDeviceList());
    askForDevice().catch(error => console.error('Could not check the device:', error));
}
