// Shapes of a stored chat message and of a chat's metadata, as upstream's chat files have them.

type MessageTimestamp = string | number | Date;
type ChatMessageExtra = BaseMessageExtra & Record<string, any>;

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
