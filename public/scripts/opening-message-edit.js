/* global BigInt */
/** Apply edited roots and affected group summaries to a cached, possibly paged opening list.
 * @param {any[]} layout
 * @param {any} first
 * @param {any} edit
 * @param {(alternative: any) => string|null} nodeId
 */
export function openingMessageEdit(layout, first, edit, nodeId) {
    if (!Array.isArray(layout) || !first) return null;
    const byGroup = new Map(layout.map(group => [group.group, group]));
    for (const before of edit.before) {
        const cached = byGroup.get(before.group);
        if (cached ? cached.count !== before.count || cached.greetingStored !== before.greetingStored || JSON.stringify(cached.greeting) !== JSON.stringify(before.greeting)
            : before.count !== 0 || before.greeting) return null;
    }
    let offset = 0;
    const segments = layout.map(group => {
        const read = index => ({ text: first.swipes?.[index] ?? null, info: first.swipe_info?.[index] ?? null });
        const virtual = group.greeting && !group.greetingStored ? read(offset++) : null;
        const stored = Array.from({ length: group.count }, () => read(offset++));
        return { ...group, virtual, stored };
    });
    const rowsByGroup = new Map(segments.map(group => [group.group, group]));
    // Positions are one-based within each group's stored roots, before and after the batch.
    for (const move of [...edit.moves].sort((a, b) => b.from_place - a.from_place)) {
        const source = rowsByGroup.get(move.from_group);
        const row = source?.stored[move.from_place - 1];
        if (!row || (row.info?.node_id && row.info.node_id !== move.node)) return null;
        source.stored.splice(move.from_place - 1, 1);
    }
    for (const move of [...edit.moves].sort((a, b) => a.to_place - b.to_place)) {
        let target = rowsByGroup.get(move.to_group);
        if (!target) {
            target = { group: move.to_group, greeting: null, greetingStored: false, count: 0, virtual: null, stored: [] };
            rowsByGroup.set(move.to_group, target);
            segments.push(target);
        }
        if (move.to_place < 1 || move.to_place > target.stored.length + 1) return null;
        target.stored.splice(move.to_place - 1, 0, { text: move.alternative.mes, info: move.alternative });
    }
    for (const update of edit.groups) {
        const segment = rowsByGroup.get(update.group);
        if (!segment) {
            if (update.count || update.greeting) return null;
            continue;
        }
        if (segment.stored.length !== update.count) return null;
        Object.assign(segment, { count: update.count, greetingStored: update.greetingStored, greeting: update.greeting });
        const greeting = update.greeting && { id: update.greeting.id, hash: update.greeting.hash, avatar: update.greeting.avatar };
        segment.virtual = update.virtual ? { text: update.virtual.mes, info: { ...update.virtual, greeting, node_id: nodeId(update.virtual) } } : null;
        segment.stored = segment.stored.map((row, index) => ({ ...row, info: row.info && { ...row.info, greeting: update.greetingStored && index === 0 ? greeting : null } }));
    }
    // Live greeting groups retain card order; remaining groups follow the server's numeric order.
    const greetings = segments.filter(group => group.greeting);
    const rest = segments.filter(group => !group.greeting && group.stored.length).sort((a, b) => BigInt(a.group) < BigInt(b.group) ? -1 : BigInt(a.group) > BigInt(b.group) ? 1 : 0);
    const ordered = [...greetings, ...rest];
    const rows = ordered.flatMap(group => [...(group.virtual ? [group.virtual] : []), ...group.stored]);
    const selected = rows.findIndex(row => row.info?.node_id === first.node_id);
    if (selected < 0) return null;
    return {
        opening_layout: ordered.map(({ virtual: _virtual, stored: _stored, ...group }) => group),
        openings: { total: rows.length, stored: ordered.reduce((sum, group) => sum + group.count, 0), default_index: selected,
            alternatives: rows.flatMap((row, index) => row.info && typeof row.text === 'string' ? [{ ...row.info, mes: row.text, index }] : []) },
    };
}
