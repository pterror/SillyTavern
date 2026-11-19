import express from 'express';
import sanitize from 'sanitize-filename';

import { groupOfApi } from '../bundle-files.js';
import { readBundle, writeBundle } from '../bundle-store.js';
import { isPlainObject } from '../util.js';
import { setAtPath } from '../../public/scripts/hash-utils.js';

export const router = express.Router();

router.post('/save', async function (request, response) {
    const group = groupOfApi(request.body.apiId);
    if (!request.body.preset || !group) {
        return response.sendStatus(400);
    }
    const name = await writeBundle(request.user.directories, group, request.body.name, request.body.preset);
    return name ? response.send({ name }) : response.sendStatus(400);
});

router.post('/save-partial', async function (request, response) {
    const group = groupOfApi(request.body.apiId);
    if (!group || !sanitize(String(request.body.name ?? ''))) {
        return response.sendStatus(400);
    }
    const preset = await readBundle(request.user.directories, group, request.body.name);
    if (!preset) {
        return response.sendStatus(404);
    }

    const fieldPath = request.body.path;
    const value = request.body.value;

    if (!isPlainObject(preset.extensions)) {
        preset.extensions = {};
    }

    if (fieldPath) {
        setAtPath(preset.extensions, fieldPath, value);
    } else {
        preset.extensions = value;
    }

    await writeBundle(request.user.directories, group, request.body.name, preset);
    return response.send({ ok: true });
});
