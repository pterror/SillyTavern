/**
 * Row listed before `hashRows`: a folder at the top level (folder case "none").
 * A folder's `members` and thumbnails are drawn as a group's collage (`getGroupAvatarView`).
 * @typedef {{ id: string, name?: string, thing?: string, count?: number, countApprox?: boolean, open?: true, members?: string[], member_thumbnails?: Record<string, string | null>, member_thumbnails_still?: Record<string, string> }} LeadRow
 * @typedef {{ id: string, name: string, thing: string }} ShownFolder the folder a folder case lists
 */

/** @typedef {{id:string, isGroup:boolean, version:number|null, favHash:number, tagIdsHash:number, contentHash:number, date_added:number, create_date:number|null, date_last_chat:number, chat_size:number, data_size:number, chat:string|null}} HashRow */

/**
 * @param {ArrayBuffer} buffer
 * @returns {{seq: number, token: string|null, total: number|undefined, totalApprox: boolean, hidden: number|undefined, hiddenApprox: boolean, more: boolean, cursor: string|undefined, hashRows: HashRow[], favHashRows: HashRow[]|undefined, nameStyles: import('@st/protocol/name-styles').NameStyles|undefined, leadRows: LeadRow[], folder: ShownFolder|undefined}}
 */
export function deserializeQueryHashesBinary(buffer) {
    const view = new DataView(buffer);
    const decoder = new TextDecoder();
    let offset = 0;

    const headerFlags = view.getUint8(offset); offset += 1;
    const hasTotal = (headerFlags & 0b01) !== 0;
    const totalApprox = (headerFlags & 0b10) !== 0;
    const more = (headerFlags & 0b100) !== 0;
    const hasCursor = (headerFlags & 0b1000) !== 0;
    const hasHidden = (headerFlags & 0b10000) !== 0;
    const hasFavs = (headerFlags & 0b100000) !== 0;
    const hasNameStyles = (headerFlags & 0b1000000) !== 0;
    const hasLead = (headerFlags & 0b10000000) !== 0;
    const seq = view.getFloat64(offset, true); offset += 8;
    const total = view.getFloat64(offset, true); offset += 8;

    const readRows = () => {
        const rowCount = view.getUint16(offset, true); offset += 2;
        /** @type {HashRow[]} */
        const rows = [];
        for (let i = 0; i < rowCount; i++) {
            const flags = view.getUint8(offset); offset += 1;
            const isGroup = (flags & 0b1) !== 0;
            const hasCreateDate = (flags & 0b10) !== 0;

            const idLen = view.getUint16(offset, true); offset += 2;
            const id = decoder.decode(new Uint8Array(buffer, offset, idLen)); offset += idLen;

            let version = null, favHash = 0, tagIdsHash = 0, contentHash = 0;
            if (isGroup) {
                favHash = view.getUint32(offset, true); offset += 4;
                tagIdsHash = view.getUint32(offset, true); offset += 4;
                contentHash = view.getUint32(offset, true); offset += 4;
            } else {
                version = view.getFloat64(offset, true); offset += 8;
                tagIdsHash = view.getUint32(offset, true); offset += 4;
            }

            const date_added = view.getFloat64(offset, true); offset += 8;
            const createDateRaw = view.getFloat64(offset, true); offset += 8;
            const date_last_chat = view.getFloat64(offset, true); offset += 8;
            const chat_size = view.getFloat64(offset, true); offset += 8;
            const data_size = view.getFloat64(offset, true); offset += 8;

            const chatLen = view.getUint16(offset, true); offset += 2;
            const chat = chatLen > 0 ? decoder.decode(new Uint8Array(buffer, offset, chatLen)) : null;
            offset += chatLen;

            rows.push({
                id, isGroup, version, favHash, tagIdsHash, contentHash,
                date_added, create_date: hasCreateDate ? createDateRaw : null, date_last_chat, chat_size, data_size, chat,
            });
        }
        return rows;
    };

    const hashRows = readRows();

    const tokenLen = view.getUint16(offset, true); offset += 2;
    const token = tokenLen > 0 ? decoder.decode(new Uint8Array(buffer, offset, tokenLen)) : null;
    offset += tokenLen;

    let cursor;
    if (hasCursor) {
        const cursorLen = view.getUint16(offset, true); offset += 2;
        cursor = decoder.decode(new Uint8Array(buffer, offset, cursorLen));
        offset += cursorLen;
    }

    let hidden;
    let hiddenApprox = false;
    if (hasHidden) {
        hiddenApprox = (view.getUint8(offset) & 0b1) !== 0; offset += 1;
        hidden = view.getFloat64(offset, true); offset += 8;
    }

    const favHashRows = hasFavs ? readRows() : undefined;

    let nameStyles;
    if (hasNameStyles) {
        const nameStylesLength = view.getUint32(offset, true); offset += 4;
        nameStyles = JSON.parse(decoder.decode(new Uint8Array(buffer, offset, nameStylesLength)));
        offset += nameStylesLength;
    }

    /** @type {{ leadRows?: LeadRow[], folder?: ShownFolder }} */
    let lead = {};
    if (hasLead) {
        const leadLen = view.getUint32(offset, true); offset += 4;
        lead = JSON.parse(decoder.decode(new Uint8Array(buffer, offset, leadLen)));
        offset += leadLen;
    }

    return { seq, token, total: hasTotal ? total : undefined, totalApprox, hashRows, hidden, hiddenApprox, more, cursor, favHashRows, nameStyles, leadRows: lead.leadRows ?? [], folder: lead.folder };
}
