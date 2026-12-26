import { EventEmitter } from '../lib/eventemitter.js';

export const event_types = {
    APP_READY: 'app_ready',
    // TODO: Naming convention is inconsistent with other events
    SETTINGS_LOADED: 'settings_loaded',
    SETTINGS_UPDATED: 'settings_updated',
    SETTINGS_LOADED_BEFORE: 'settings_loaded_before',
    CHATCOMPLETION_SOURCE_CHANGED: 'chatcompletion_source_changed',
    CHATCOMPLETION_MODEL_CHANGED: 'chatcompletion_model_changed',
    OAI_PRESET_CHANGED_BEFORE: 'oai_preset_changed_before',
    OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after',
    CHARACTER_EDITOR_OPENED: 'character_editor_opened',
    CHARACTER_EDITED: 'character_edited',
    CHARACTER_PAGE_LOADED: 'character_page_loaded',
    // TODO: Naming convention is inconsistent with other events
    CHARACTER_DELETED: 'characterDeleted',
    ONLINE_STATUS_CHANGED: 'online_status_changed',
    CHARACTER_MANAGEMENT_DROPDOWN: 'charManagementDropdown',
};

export const eventSource = new EventEmitter([event_types.APP_READY]);
