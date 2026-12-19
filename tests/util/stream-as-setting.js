import { writeSettingsKeys } from '../../src/settings-store.js';

/**
 * Middleware that writes a request's `stream`/`streaming` flag to the backends' streaming settings before the route
 * runs, since the server reads streaming from stored settings, not the request. Only for requests naming an owner
 * (`owner_id`, `character_avatar` or `group_id`).
 * @returns {import('express').RequestHandler}
 */
export function streamAsSetting() {
    return async (request, _response, next) => {
        const body = request.body;
        const streaming = typeof body?.stream === 'boolean' ? body.stream : (typeof body?.streaming === 'boolean' ? body.streaming : undefined);
        if (streaming !== undefined && (body.owner_id || body.character_avatar || body.group_id)) {
            await writeSettingsKeys(request.user.directories, {
                'textgenerationwebui_settings.streaming': streaming,
                'oai_settings.stream_openai': streaming,
                'kai_settings.streaming_kobold': streaming,
                'nai_settings.streaming_novel': streaming,
            });
        }
        next();
    };
}
