import express from 'express';

import { color } from '../util.js';
import { forbiddenRegExp } from '../middleware/validateFileName.js';
import { groupDigestContentHash, groupDigestFavHash, groupDigestTagIdsHash, normalizeFav } from '../../public/scripts/hash-utils.js';
import { normalizeGroupId, storedGroup } from '../group-id.js';
import { requestStore, userStore } from '../user-stores.js';
import { TYPE } from '../library-engine.js';
import { requestSession, requireSessionHeader } from '../request-session.js';
import { droppedOf, moveToChatNamed } from '../chat-request.js';
import { groupTexts, textCounts } from '../text-token-counts.js';
import { settingsContextOf } from '../settings-reads.js';

export const router = express.Router();
router.use(requireSessionHeader);

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function toRequestGroupId(value) {
    const id = normalizeGroupId(value);
    if (id !== null) return id;
    if (typeof value === 'string' && value !== '' && !forbiddenRegExp.test(value)) return value;
    return null;
}

/** @type {import('express').RequestHandler} */
function validateGroupIdBody(request, response, next) {
    const id = toRequestGroupId(request.body?.id);
    if (id === null) {
        return response.sendStatus(400);
    }
    request.body.id = id;
    next();
}

/**
 * Warns if group data contains deprecated metadata keys and removes them.
 * @param {object} groupData Group data object
 */
function warnOnGroupMetadata(groupData) {
    if (typeof groupData !== 'object' || groupData === null) {
        return;
    }
    ['chat_metadata', 'past_metadata'].forEach(key => {
        if (Object.hasOwn(groupData, key)) {
            console.warn(color.yellow(`Group JSON data for "${groupData.id}" contains deprecated key "${key}".`));
            delete groupData[key];
        }
    });
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string[]} ids
 * @returns {Promise<Record<string, Record<string, any>>>}
 */
export async function getGroupsByIds(directories, ids) {
    const groups = await (await userStore(directories)).lib.groups(ids);
    /** @type {Record<string, Record<string, any>>} */
    const result = {};
    ids.forEach((id, i) => {
        if (groups[i]) result[id] = /** @type {Record<string, any>} */ (groups[i]);
    });
    return result;
}

/**
 * @param {import('../user-stores.js').UserStore} store
 * @param {import('express').Request} request
 * @param {bigint} tree
 * @param {import('../request-session.js').RequestSession} [acted]
 * @returns {Promise<{ chat_id: string, chats: string[] }>}
 */
async function groupChats(store, request, tree, acted) {
    const session = acted ?? await requestSession(store.chats, request, tree);
    const chats = [];
    /** @type {string | undefined} */
    let after;
    for (;;) {
        const page = await store.chats.chatList({ tree, session: session.reader().session ?? undefined, after, limit: 500 });
        chats.push(...await store.chats.chatIdsOf(tree, page.rows));
        if (!page.more || page.rows.length === 0) break;
        after = page.rows[page.rows.length - 1].position;
    }
    return { chat_id: await store.chats.compatChatId(session.reader().session, session.identifier, tree), chats };
}

/**
 * @param {import('express').Request} request
 * @param {string[]} ids
 * @returns {Promise<(Record<string, any> | null)[]>}
 */
export async function groupObjects(request, ids) {
    const store = await requestStore(request);
    const { lib } = store;
    const entities = await lib.entities(await lib.ids(TYPE.group, ids));
    const groups = await lib.groups(ids);
    return Promise.all(groups.map(async (g, i) => {
        const e = entities[i];
        if (!g || !e) return null;
        return { ...g, ...(await groupChats(store, request, e.id)) };
    }));
}

/**
 * @param {Record<string, any>} group
 */
export function groupDigests(group) {
    return {
        favHash: groupDigestFavHash(group) >>> 0,
        tagIdsHash: groupDigestTagIdsHash(group) >>> 0,
        contentHash: groupDigestContentHash(group) >>> 0,
    };
}

const BATCH_MAX_IDS = 500;

router.post('/batch', async (request, response) => {
    try {
        const ids = [...new Set((Array.isArray(request.body?.ids) ? request.body.ids : []).map(toRequestGroupId).filter(id => id !== null))];
        if (ids.length > BATCH_MAX_IDS) {
            return response.status(400).send({ error: `at most ${BATCH_MAX_IDS} distinct ids per request` });
        }
        const fields = Array.isArray(request.body?.fields) ? request.body.fields : null;
        if (ids.length === 0) {
            return response.send([]);
        }
        const data = (await groupObjects(request, ids)).filter(g => g !== null).map(full => {
            if (!fields) return full;
            /** @type {Record<string, any>} */
            const filtered = { id: /** @type {any} */ (full).id };
            for (const field of fields) {
                if (field in /** @type {any} */ (full)) filtered[field] = /** @type {any} */ (full)[field];
            }
            return filtered;
        });
        return response.send(data);
    } catch (err) {
        console.error(err);
        response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Response} response
 * @param {string} id
 * @param {unknown} error
 */
function sendGroupSaveFailed(response, id, error) {
    console.error(`Could not save group ${id}:`, error);
    return response.status(500).send({ error: 'The group could not be saved, so the change was not applied. See the server console for details.' });
}

router.post('/create', async (request, response) => {
    if (!request.body) {
        return response.sendStatus(400);
    }

    warnOnGroupMetadata(request.body);
    const id = String(Date.now());
    const groupMetadata = {
        id: id,
        name: request.body.name ?? 'New Group',
        members: request.body.members ?? [],
        avatar_url: request.body.avatar_url,
        allow_self_responses: !!request.body.allow_self_responses,
        activation_strategy: request.body.activation_strategy ?? 0,
        generation_mode: request.body.generation_mode ?? 0,
        disabled_members: request.body.disabled_members ?? [],
        fav: normalizeFav(request.body.fav),
        auto_mode_delay: request.body.auto_mode_delay ?? 5,
        generation_mode_join_prefix: request.body.generation_mode_join_prefix ?? '',
        generation_mode_join_suffix: request.body.generation_mode_join_suffix ?? '',
    };
    try {
        const { lib } = await requestStore(request);
        await lib.writeGroup(storedGroup(groupMetadata));
        const [group] = await groupObjects(request, [id]);
        return response.send(group);
    } catch (error) {
        return sendGroupSaveFailed(response, id, error);
    }
});

const GROUP_PARTIAL_ALLOWED_FIELDS = new Set([
    'name', 'members', 'disabled_members', 'chat_id', 'chats',
    'generation_mode', 'generation_mode_join_prefix', 'generation_mode_join_suffix',
    'activation_strategy', 'auto_mode_delay', 'allow_self_responses',
    'avatar_url', 'hideMutedSprites', 'fav', 'date_last_chat',
]);

const GROUP_READ_TIME_FIELDS = new Set(['chat_id', 'chats', 'date_last_chat']);

router.post('/save-partial', validateGroupIdBody, async (request, response) => {
    const { id, props } = request.body;
    if (!props || typeof props !== 'object' || Array.isArray(props)) {
        return response.sendStatus(400);
    }

    warnOnGroupMetadata(props);
    /** @type {Record<string, any>} */
    const safeProps = {};
    for (const [key, value] of Object.entries(props)) {
        if (GROUP_PARTIAL_ALLOWED_FIELDS.has(key) && !GROUP_READ_TIME_FIELDS.has(key)) {
            safeProps[key] = value;
        }
    }

    const { lib } = await requestStore(request);
    try {
        const written = await lib.updateGroup(id, group => Object.assign(group, safeProps));
        if (!written) return response.sendStatus(404);
        if (Object.hasOwn(props, 'chat_id')) {
            await moveToChatNamed(request, response, { group: id }, props.chat_id);
        }
    } catch (error) {
        return sendGroupSaveFailed(response, id, error);
    }
    const counts = await textCounts(request.user.directories, settingsContextOf({ groupId: id }), groupTexts(safeProps)).catch((error) => {
        console.error('Could not count the group\'s texts:', error);
        return null;
    });
    return response.send({ ok: true, ...(counts ? { text_counts: counts } : {}) });
});

router.post('/members', validateGroupIdBody, async (request, response) => {
    const { id, op, avatar, new_avatar: newAvatar } = request.body;
    if (typeof avatar !== 'string' || !avatar || !['add', 'remove', 'up', 'down', 'mute', 'unmute', 'replace'].includes(op)) {
        return response.status(400).send({ error: 'avatar and op (add, remove, up, down, mute, unmute, replace) are required' });
    }
    if (op === 'replace' && (typeof newAvatar !== 'string' || !newAvatar)) {
        return response.status(400).send({ error: 'replace needs new_avatar' });
    }
    const { lib } = await requestStore(request);
    /** @type {{ members: string[], disabled_members: string[] } | null} */
    let membership = null;
    try {
        const written = await lib.updateGroup(id, group => {
            const members = Array.isArray(group.members) ? [...group.members] : [];
            const disabled = Array.isArray(group.disabled_members) ? [...group.disabled_members] : [];
            const at = members.indexOf(avatar);
            if (op === 'add' && at === -1) members.unshift(avatar);
            if (op === 'remove' && at !== -1) members.splice(at, 1);
            if (op === 'remove' && disabled.includes(avatar)) disabled.splice(disabled.indexOf(avatar), 1);
            const swapWith = op === 'up' ? at - 1 : op === 'down' ? at + 1 : -1;
            if (at !== -1 && swapWith >= 0 && swapWith < members.length) [members[at], members[swapWith]] = [members[swapWith], members[at]];
            if (op === 'mute' && at !== -1 && !disabled.includes(avatar)) disabled.push(avatar);
            if (op === 'unmute' && disabled.includes(avatar)) disabled.splice(disabled.indexOf(avatar), 1);
            if (op === 'replace' && at !== -1) {
                members[at] = newAvatar;
                if (disabled.includes(avatar)) disabled[disabled.indexOf(avatar)] = newAvatar;
            }
            group.members = members;
            group.disabled_members = disabled;
            membership = { members, disabled_members: disabled };
        });
        if (!written || !membership) return response.sendStatus(404);
    } catch (error) {
        return sendGroupSaveFailed(response, id, error);
    }
    return response.send(membership);
});

router.post('/delete', validateGroupIdBody, async (request, response) => {
    const id = request.body.id;
    const store = await requestStore(request);
    const [tree] = await store.lib.ids(TYPE.group, [id]);
    /** @type {any} */
    let drops = null;
    if (tree !== null) {
        const session = await requestSession(store.chats, request, tree);
        const deleted = await store.chats.deleteTree({ tree, actor: session.actor() });
        drops = droppedOf(deleted);
        if (drops) console.warn(`[groups/delete] Deleting group ${id} dropped:`, JSON.stringify(drops));
        await store.lib.deleteEntity(TYPE.group, id);
    }
    return response.send({ ok: true, ...(drops ? { dropped: drops } : {}) });
});
