import { power_user } from './scripts/power-user';
import { oai_settings } from './scripts/chat-completion-settings';
import { textgenerationwebui_settings } from './scripts/textgen-settings';
import { IGNORE_SYMBOL } from './scripts/constants';

declare global {
    // Custom types
    type InstructSettings = typeof power_user.instruct;
    type ContextSettings = typeof power_user.context;
    type ReasoningSettings = typeof power_user.reasoning;
    type ChatCompletionSettings = typeof oai_settings;
    type TextCompletionSettings = typeof textgenerationwebui_settings;
    type MessageTimestamp = string | number | Date;
    type ChatMessageExtra = BaseMessageExtra & Record<string, any>;

    /** A character as the server lists it, with its card once that is read. */
    interface Character {
        name: string;
        /** File name of the picture; the character's key in the page. */
        avatar: string;
        /** The character's id. */
        thing?: string;
        fav: boolean | string;
        tags: string[];
        talkativeness: number;
        create_date: string;
        /** The card is not read yet: its texts are missing. */
        shallow?: boolean;
        /** Card fields as the card file has them. */
        data: Record<string, any>;
        [key: string]: any;
    }

    interface Group {
        id: string;
        /** Entity id assigned by the server; not saved to the group file. */
        thing?: string;
        name: string;
        members: string[];
        disabled_members: string[];
        chat_id: string;
        chats: string[];
        generation_mode?: number;
        generation_mode_join_prefix?: string;
        generation_mode_join_suffix?: string;
        activation_strategy?: number;
        auto_mode_delay?: number;
        allow_self_responses?: boolean;
        avatar_url?: string;
        fav?: boolean;
        date_last_chat?: MessageTimestamp;
    }

    interface ChatMetadata {
        tainted?: boolean;
        integrity?: string;
        scenario?: string;
        persona?: string;
        [key: string]: any;
    }

    interface ChatMessage {
        name?: string;
        mes?: string;
        title?: string;
        gen_started?: MessageTimestamp;
        gen_finished?: MessageTimestamp;
        send_date?: MessageTimestamp;
        is_user?: boolean;
        is_system?: boolean;
        force_avatar?: string;
        original_avatar?: string;
        extra?: ChatMessageExtra;
        node_id?: string | null;
        /** The stored message can't be read: only `node_id` and its place among siblings are real. */
        damaged?: true;
        /** Persona a user message was sent as; unset means the chat's current persona. */
        persona?: string;
    };

    interface ToolInvocation {
        id: string;
        displayName: string;
        name: string;
        parameters: string;
        result: string;
        /** Thought signature of the call. */
        signature: string | null;
        /** Reasoning of the turn that called the tool. */
        reasoning: string | null;
        error?: boolean;
    }

    interface BaseMessageExtra {
        api?: string;
        model?: string;
        type?: string;
        gen_id?: number;
        bias?: string;
        memory?: string;
        display_text?: string;
        reasoning_display_text?: string;
        reasoning?: string;
        reasoning_duration?: number;
        /** How the reasoning came about: by the model, parsed out of the text, written or edited by the user. */
        reasoning_type?: string;
        /** Encrypted signature of the reasoning text. */
        reasoning_signature?: string | null;
        tool_invocations?: ToolInvocation[];
        title?: string;
        isSmallSys?: boolean;
        token_count?: number;
        /** When false, the message cannot be swiped. */
        swipeable?: boolean;
        files?: FileAttachment[];
        inline_image?: boolean;
        media_display?: string;
        media_index?: number;
        media?: MediaAttachment[],
        /** @deprecated Use `files` instead */
        file?: FileAttachment;
        /** @deprecated Use `media` instead */
        image?: string;
        /** @deprecated Use `media` instead */
        video?: string;
        /** @deprecated Use `media` with `media_display = 'gallery'` instead */
        image_swipes?: string[];
        /** @deprecated Use `MediaAttachment.append_title` instead */
        append_title?: boolean;
        /** @deprecated Use `MediaAttachment.generation_type` instead */
        generationType?: number;
        /** @deprecated Use `MediaAttachment.negative` instead */
        negative?: string;
        /** Will exclude this message from prompt processing */
        [IGNORE_SYMBOL]?: boolean;
    }

    type FileAttachment = {
        url: string;
        size: number;
        name: string;
        /** Milliseconds since the epoch. */
        created: number;
        text?: string;
    };

    type MediaAttachment = MediaAttachmentProps & ImageGenerationAttachmentProps & ImageCaptionAttachmentProps;

    interface MediaAttachmentProps {
        url: string;
        title?: string;
        type: string;
        source?: string;
    }

    interface ImageGenerationAttachmentProps {
        generation_type?: number;
        negative?: string;
        width?: number;
        height?: number;
    }

    interface ImageCaptionAttachmentProps {
        /** Append title to the message text in case of non-inline captions. */
        append_title?: boolean;
        /** Marker for captioned images to prevent auto-caption from firing again. */
        captioned?: boolean;
    }

    interface ChatCompletionMessage {
        name?: string;
        role: string;
        content: string;
    }

    // Global namespace modules
    interface Window {
        ai: any;
    }

    // Jquery plugins
    interface JQuery {
        pagination(method: 'getCurrentPageNum'): number;
        pagination(method: string, options?: any): JQuery;
        pagination(options?: any): JQuery;
    }

    // NPM package doesn't have the 'queue' property in the type definition
    interface JQueryTransitOptions {
        queue?: boolean;
    }

    namespace Select2 {
        interface Options<Result = DataFormat | GroupedDataFormat, RemoteResult = any> {
            /**
             * Extends Select2 v4 plugin by adding an option to set a placeholder for the 'search' input field
             * [Custom Field]
             * @default ''
             */
            searchInputPlaceholder?: string;

            /**
             * Extends select2 plugin by adding a custom css class for the 'search' input field
             * [Custom Field]
             * @default ''
             */
            searchInputCssClass?: string;
        }
    }

    /**
     * Translates a text to a target language using a translation provider.
     * @param text Text to translate
     * @param lang Target language
     * @param provider Translation provider
     */
    function translate(text: string, lang: string, provider?: string | null): Promise<string>;

    interface ConvertVideoArgs {
        buffer: Uint8Array;
        name: string;
    }

    /**
     * Converts a video file to an animated WebP format using FFmpeg.
     * @param args - The arguments for the conversion function.
     */
    function convertVideoToAnimatedWebp(args: ConvertVideoArgs): Promise<Uint8Array>;

    type ColorPickerEvent = Omit<JQuery.ChangeEvent<HTMLElement>, "detail"> & {
        detail: {
            rgba: string;
        }
    };
}
