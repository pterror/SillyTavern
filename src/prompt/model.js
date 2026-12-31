export const ROOT = 'prompt';

const TEXT = Symbol('own text');
const OUTLET_PATTERN = /\{\{\s*outlet\s*::\s*([^{}]*?)\s*\}\}/gi;

/** @typedef {'system'|'user'|'assistant'|'tool'} Role */

/**
 * @typedef {object} Position
 * @property {true} [first] Before the parent's own text.
 * @property {true} [last] After the parent's own text (default).
 * @property {string} [before] Section id to precede, under that section's parent.
 * @property {string} [after] Section id to follow, under that section's parent.
 * @property {number} [fromEnd] Index from the end among the parent's provider-made children.
 * @property {number} [fromStart] Index from the start among the parent's provider-made children.
 * @property {number} [fromEndRendered] Index from the end among the parent's rendered pieces, after `fitBudget`.
 * @property {string} [outlet] At `{{outlet::name}}` in the parent's text; `place` sets it for declared outlets.
 */

/**
 * @typedef {object} Joins
 * @property {boolean} [trimNewline] Strip one trailing newline from the previous piece first.
 * @property {boolean} [breakBefore] Insert '\n' unless the previous piece ends with one.
 * @property {boolean} [spaceBefore] Insert ' ' unless the previous piece ends with whitespace.
 */

/**
 * `empty: id` holds when that section renders '' or is absent. It is evaluated at render time; all other conditions
 * in `collectSections`.
 * @typedef {{ always: true } | { types: string[] } | { all: Condition[] } | { any: Condition[] } | { not: Condition } | { is: boolean, by: string } | { empty: string }} Condition
 */

/**
 * @typedef {object} ComposeArgs
 * @property {string} inner Own text and children joined as without `compose`.
 * @property {(id: string) => string} child Rendered text of a child; '' when absent.
 * @property {(name: string) => string} outlet
 */

/**
 * @typedef {object} Section
 * @property {string} id Unique; `parent`, `at.before` and `at.after` refer to it.
 * @property {string} [parent] Defaults to `ROOT`.
 * @property {Position} [at]
 * @property {number} [order] Sort key among siblings at the same position; ties break by id.
 * @property {string} [fallback] Parent id to use (placed last) when `parent` is absent from the prompt.
 * @property {Condition} [when] Omitted means always. After `collectSections`, only the render-time remainder is left.
 * @property {string} [text] Macros already substituted. `{{outlet::name}}` declares an outlet.
 * @property {(args: ComposeArgs) => string} [compose] Template used instead of joining children.
 * @property {string[]} [outlets] Outlets declared by `compose`.
 * @property {string} [provider] `registerProvider` id whose sections become children.
 * @property {string} [providedBy] Parent id; `collectSections` sets it on provider-made sections.
 * @property {Role} [role] Makes the section a message holding all descendant text.
 * @property {string} [name] Speaker name.
 * @property {'keep'|'drop'|'trim'} [budget] 'keep' (default) always sent; 'drop' all or nothing; 'trim' drops its
 *   'drop' children one at a time.
 * @property {number} [priority] Budget fill order among droppable sections, lowest first.
 * @property {'start'|'end'} [trimFrom] End that 'trim' drops children from first.
 * @property {string} [join] Separator between own text and children.
 * @property {boolean} [trimEach] Trim each piece before joining.
 * @property {boolean} [skipEmpty] Skip empty pieces; render nothing when all are empty.
 * @property {'start'|'both'} [trim] Trim the joined result.
 * @property {Joins} [joins] Text format only: append to the previous message.
 * @property {boolean} [squash] Chat format only: merge into an adjacent system message.
 * @property {boolean} [continued] The reply continues this message.
 * @property {string} [part] Itemization category.
 * @property {Record<string, any>} [data] Format-specific extras (speaker, media, tool calls).
 */

/**
 * @typedef {object} PlacedNode
 * @property {Section} section
 * @property {Array<PlacedNode|typeof TEXT>} items
 * @property {Map<string, PlacedNode>} outlets
 * @property {PlacedNode[]} deferred
 */

export class PromptPlacementError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PromptPlacementError';
    }
}

export class PromptOverBudgetError extends Error {
    /**
     * @param {number} budget
     * @param {number} kept
     * @param {{ id: string, tokens: number }[]} sections
     */
    constructor(budget, kept, sections) {
        const listed = sections.map(s => `${s.id} (${s.tokens})`).join(', ');
        super(`prompt over budget: kept sections need ${kept} tokens, budget is ${budget}; largest: ${listed}`);
        this.name = 'PromptOverBudgetError';
        this.budget = budget;
        this.kept = kept;
        this.sections = sections;
    }
}

/**
 * @param {string} text
 * @returns {string} `text` with `{{outlet::…}}` removed
 */
export function withoutOutletReferences(text) {
    return typeof text === 'string' ? text.replace(OUTLET_PATTERN, '') : text;
}

/**
 * @param {string} name
 * @returns {string}
 */
export function outletId(name) {
    return `outlet:${name}`;
}

/**
 * @param {Section} section
 * @returns {string[]}
 */
function declaredOutlets(section) {
    const names = new Set(section.outlets ?? []);
    if (typeof section.text === 'string') {
        for (const match of section.text.matchAll(OUTLET_PATTERN)) names.add(match[1]);
    }
    return [...names];
}

/** @type {Map<string, (state: any) => Section[] | Promise<Section[]>>} */
const providers = new Map();

/**
 * @param {string} id
 * @param {(state: any) => Section[] | Promise<Section[]>} provide
 */
export function registerProvider(id, provide) {
    providers.set(id, provide);
}

/**
 * @param {string} id
 * @param {any} state
 * @returns {Promise<Section[]>}
 */
export async function provide(id, state) {
    const provider = providers.get(id);
    if (!provider) throw new Error(`unknown provider: ${id}`);
    return provider(state);
}

/**
 * Evaluates the generation-time parts of `condition`; returns a boolean, or the render-time remainder.
 * @param {Condition|undefined} condition
 * @param {{ type?: string }} generation
 * @returns {boolean | Condition}
 */
export function settle(condition, generation) {
    if (!condition) return true;
    if ('always' in condition) return true;
    if ('types' in condition) return condition.types.length === 0 || condition.types.includes(String(generation.type ?? 'normal'));
    if ('is' in condition) return condition.is;
    if ('empty' in condition) return condition;
    if ('not' in condition) {
        const inner = settle(condition.not, generation);
        return typeof inner === 'boolean' ? !inner : { not: inner };
    }
    if ('all' in condition || 'any' in condition) {
        const every = 'all' in condition;
        const parts = (every ? condition.all : condition.any).map(c => settle(c, generation));
        if (parts.includes(!every)) return !every;
        const left = /** @type {Condition[]} */ (parts.filter(part => part !== every));
        if (left.length === 0) return every;
        if (left.length === 1) return left[0];
        return every ? { all: left } : { any: left };
    }
    return false;
}

/**
 * @param {Condition} condition a remainder returned by `settle`
 * @param {(id: string) => boolean} isEmpty
 * @returns {boolean}
 */
function holds(condition, isEmpty) {
    if ('empty' in condition) return isEmpty(condition.empty);
    if ('not' in condition) return !holds(condition.not, isEmpty);
    if ('all' in condition) return condition.all.every(c => holds(c, isEmpty));
    if ('any' in condition) return condition.any.some(c => holds(c, isEmpty));
    return settle(condition, {}) === true;
}

/**
 * @param {Section[]} sections
 * @param {{ type?: string }} generation
 * @param {Record<string, any>} [providerState] by provider id
 * @returns {Promise<Section[]>}
 */
export async function collectSections(sections, generation, providerState = {}) {
    /**
     * @param {Section} section
     * @returns {Section | null} null when `when` settles false
     */
    const settled = section => {
        if (!section.when) return section;
        const when = settle(section.when, generation);
        if (when === false) return null;
        return { ...section, when: when === true ? undefined : when };
    };
    /** @type {Section[]} */
    const out = [];
    for (const given of sections) {
        const section = settled(given);
        if (!section) continue;
        out.push(section);
        if (!section.provider) continue;
        const made = await provide(section.provider, providerState[section.provider]);
        for (const provided of made) {
            const child = settled(provided);
            if (!child) continue;
            out.push(child.parent ? child : { ...child, parent: section.id, providedBy: section.id });
        }
    }
    return out;
}

/**
 * @param {Section} a
 * @param {Section} b
 * @returns {number}
 */
function bySortKey(a, b) {
    return (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * @param {Section[]} sections
 * @returns {{ root: PlacedNode, unplaced: { id: string, reason: string }[], byId: Map<string, Section> }}
 */
export function place(sections) {
    /** @type {Map<string, Section>} */
    const byId = new Map();
    for (const section of sections) {
        if (section.id === ROOT || byId.has(section.id)) throw new PromptPlacementError(`duplicate section id: ${section.id}`);
        byId.set(section.id, section);
    }
    for (const section of [...byId.values()]) {
        for (const name of declaredOutlets(section)) {
            const id = outletId(name);
            if (!byId.has(id)) byId.set(id, { id, parent: section.id, at: { outlet: name }, join: '\n' });
        }
    }

    /** @type {Map<string, string|null>} */
    const parentOf = new Map();

    /** @type {Set<string>} */
    const fellBack = new Set();

    /** @type {Map<string, string>} */
    const reasons = new Map();

    /** @type {Set<string>} */
    const resolving = new Set();

    /**
     * @param {string} id
     * @returns {boolean}
     */
    function resolve(id) {
        if (id === ROOT) return true;
        if (parentOf.has(id)) return parentOf.get(id) !== null;
        const section = byId.get(id);
        if (!section) return false;
        if (resolving.has(id)) throw new PromptPlacementError(`placement cycle at section ${id}`);
        resolving.add(id);
        const anchor = section.at?.before ?? section.at?.after;

        let parent;
        let reason = '';
        if (anchor !== undefined) {
            parent = resolve(anchor) ? (parentOf.get(anchor) ?? ROOT) : null;
            if (parent === null) reason = `anchor "${anchor}" not in prompt`;
        } else {
            parent = section.parent ?? ROOT;
            if (parent !== ROOT && !resolve(parent)) {
                reason = `parent "${parent}" not in prompt`;
                parent = null;
            }
        }
        if (parent === null && section.fallback && resolve(section.fallback)) {
            parent = section.fallback;
            fellBack.add(id);
        }
        resolving.delete(id);
        parentOf.set(id, parent);
        if (parent === null) reasons.set(id, reason);
        return parent !== null;
    }

    /** @type {Map<string, Section[]>} */
    const kids = new Map();
    for (const id of byId.keys()) {
        if (!resolve(id)) continue;
        const parent = (parentOf.get(id));
        if (!kids.has(parent)) kids.set(parent, []);
        kids.get(parent)?.push(/** @type {Section} */ (byId.get(id)));
    }

    /**
     * @param {Section} section
     * @returns {PlacedNode}
     */
    function build(section) {
        const list = kids.get(section.id) ?? [];
        const provided = list.filter(c => c.providedBy === section.id && !fellBack.has(c.id));
        const others = list.filter(c => !provided.includes(c));
        const k = provided.length;
        /** @type {Section[]} */
        const firsts = [];
        /** @type {Section[]} */
        const lasts = [];

        /** @type {{ section: Section, kind: number, dist: number }[][]} */
        const slots = Array.from({ length: k + 1 }, () => []);
        /** @type {Section[]} */
        const around = [];
        /** @type {Section[]} */
        const deferred = [];
        /** @type {Map<string, Section>} */
        const outlets = new Map();
        for (const child of others) {
            const at = /** @type {Position} */ (fellBack.has(child.id) ? { last: true } : (child.at ?? { last: true }));
            if (at.outlet !== undefined) outlets.set(at.outlet, child);
            else if (at.before !== undefined || at.after !== undefined) around.push(child);
            else if (at.fromEndRendered !== undefined) deferred.push(child);
            else if (at.fromEnd !== undefined) slots[Math.min(Math.max(k - at.fromEnd, 0), k)].push({ section: child, kind: 1, dist: -at.fromEnd });
            else if (at.fromStart !== undefined) slots[Math.min(Math.max(at.fromStart, 0), k)].push({ section: child, kind: 0, dist: at.fromStart });
            else if (at.first) firsts.push(child);
            else lasts.push(child);
        }
        firsts.sort(bySortKey);
        lasts.sort(bySortKey);
        for (const slot of slots) slot.sort((a, b) => a.kind - b.kind || a.dist - b.dist || bySortKey(a.section, b.section));

        /** @type {Array<Section|typeof TEXT>} */
        const ordered = [...firsts, TEXT];
        for (let i = 0; i <= k; i++) {
            ordered.push(...slots[i].map(x => x.section));
            if (i < k) ordered.push(provided[i]);
        }
        ordered.push(...lasts);

        around.sort(bySortKey);
        let pending = around;
        while (pending.length) {
            /** @type {Section[]} */
            const next = [];
            for (const child of pending) {
                const target = (child.at?.before ?? child.at?.after);
                const index = ordered.findIndex(x => x !== TEXT && x.id === target);
                if (index < 0) {
                    next.push(child);
                    continue;
                }
                if (child.at?.before !== undefined) {
                    let insertAt = index;
                    while (insertAt > 0 && isAroundOf(ordered[insertAt - 1], target, 'before') && bySortKey(/** @type {Section} */ (ordered[insertAt - 1]), child) > 0) insertAt--;
                    ordered.splice(insertAt, 0, child);
                } else {
                    let insertAt = index + 1;
                    while (insertAt < ordered.length && isAroundOf(ordered[insertAt], target, 'after') && bySortKey(/** @type {Section} */ (ordered[insertAt]), child) < 0) insertAt++;
                    ordered.splice(insertAt, 0, child);
                }
            }
            if (next.length === pending.length) {
                ordered.push(...next);
                break;
            }
            pending = next;
        }

        return {
            section,
            items: ordered.map(x => (x === TEXT ? TEXT : build(x))),
            outlets: new Map([...outlets].map(([name, child]) => [name, build(child)])),
            deferred: deferred.sort(bySortKey).map(build),
        };
    }

    const unplaced = [...reasons].map(([id, reason]) => ({ id, reason }));
    return { root: build({ id: ROOT }), unplaced, byId };
}

/**
 * @param {Section|typeof TEXT} item
 * @param {string} target
 * @param {'before'|'after'} side
 * @returns {boolean}
 */
function isAroundOf(item, target, side) {
    return item !== TEXT && item.at?.[side] === target;
}

/**
 * @param {PlacedNode} node
 * @param {string} id
 * @returns {PlacedNode|null}
 */
export function findNode(node, id) {
    if (node.section.id === id) return node;
    for (const child of [...node.items, ...node.outlets.values(), ...node.deferred]) {
        if (child === TEXT) continue;
        const found = findNode(child, id);
        if (found) return found;
    }
    return null;
}

/**
 * @param {PlacedNode} node
 * @returns {Section[]}
 */
export function childrenOf(node) {
    return node.items.filter(x => x !== TEXT).map(x => (x).section);
}

/**
 * @param {PlacedNode} root
 * @returns {{ sources: { priority: number, units: string[], trimmed: boolean, inSteps: boolean }[], unitOf: Map<string, string> }} `units`: the
 *   last to go first; `inSteps`: cut by `keptInSteps`
 */
function budgetPlan(root) {
    /** @type {{ priority: number, units: string[], trimmed: boolean, inSteps: boolean, seq: number }[]} */
    const sources = [];

    /** @type {Map<string, string>} */
    const unitOf = new Map();
    let seq = 0;

    /**
     * @param {PlacedNode} node
     * @param {string|null} unit
     */
    function mark(node, unit) {
        if (unit) unitOf.set(node.section.id, unit);
        for (const child of [...node.items, ...node.outlets.values(), ...node.deferred]) {
            if (child !== TEXT) visit(child, unit);
        }
    }

    /**
     * @param {PlacedNode} node
     * @param {string|null} unit
     */
    function visit(node, unit) {
        const section = node.section;
        if (unit) return mark(node, unit);
        if (section.budget === 'trim') {
            const children = childrenOf(node).filter(c => c.budget === 'drop');
            const units = section.trimFrom === 'end' ? children.map(c => c.id) : children.map(c => c.id).reverse();
            sources.push({ priority: section.priority ?? 0, units, trimmed: true, inSteps: section.trimFrom !== 'end', seq: seq++ });
            for (const child of [...node.items, ...node.outlets.values(), ...node.deferred]) {
                if (child === TEXT) continue;
                visit(child, child.section.budget === 'drop' ? child.section.id : null);
            }
            return;
        }
        if (section.budget === 'drop') {
            sources.push({ priority: section.priority ?? 0, units: [section.id], trimmed: false, inSteps: false, seq: seq++ });
            return mark(node, section.id);
        }
        mark(node, null);
    }

    visit(root, null);
    sources.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    return { sources, unitOf };
}

/**
 * How many of a history's newest messages to keep when not all fit. Services reuse what they computed for a prompt as
 * far as the next one starts the same, so the oldest message kept has to stay the same from one reply to the next: what
 * goes is counted from the first message in steps of up to a quarter of the budget, not just what is over.
 * @param {number[]} sizes in tokens, newest first; more than `room` together
 * @param {number} room
 * @param {number} budget
 * @returns {number}
 */
function keptInSteps(sizes, room, budget) {
    let step = budget / 4;
    while (step > room / 2 && step > 1) step /= 2;
    let left = sizes.reduce((sum, size) => sum + size, 0);
    let toDrop = Math.ceil((left - room) / step) * step;
    let kept = sizes.length;
    while (kept > 0) {
        const oldest = sizes[kept - 1];
        // A long message that fits isn't dropped to complete a step.
        if (left <= room && oldest > toDrop) break;
        left -= oldest;
        toDrop -= oldest;
        kept--;
    }
    return kept;
}

/**
 * @template R
 * @param {PlacedNode} root
 * @param {object} options
 * @param {number} options.budget
 * @param {(excluded: Set<string>, unitOf: Map<string, string>) => Promise<R>} options.render
 * @param {(rendered: R) => Promise<{ kept: number, units: Map<string, number>, describeKept: () => Promise<{ id: string, tokens: number }[]> }>} options.measure
 * @returns {Promise<{ rendered: R, excluded: Set<string>, total: number }>}
 */
export async function fitBudget(root, { budget, render, measure }) {
    const { sources, unitOf } = budgetPlan(root);
    const full = await render(new Set(), unitOf);
    const { kept, units, describeKept } = await measure(full);
    if (kept > budget) {
        const largest = (await describeKept()).sort((a, b) => b.tokens - a.tokens).slice(0, 5);
        throw new PromptOverBudgetError(budget, kept, largest);
    }
    let total = kept;

    /** @type {Set<string>} */
    const excluded = new Set();
    for (const source of sources) {
        const sizes = source.units.map(unit => units.get(unit) ?? 0);
        if (source.inSteps && total + sizes.reduce((sum, size) => sum + size, 0) > budget) {
            for (const unit of source.units.slice(keptInSteps(sizes, budget - total, budget))) excluded.add(unit);
            // The room left is for the messages to come: anything else put there would have to go again for them.
            total = budget;
            continue;
        }
        let stopped = false;
        for (const unit of source.units) {
            const tokens = units.get(unit) ?? 0;
            if (!stopped && total + tokens <= budget) {
                total += tokens;
                continue;
            }
            excluded.add(unit);
            if (source.trimmed) stopped = true;
        }
    }
    const rendered = excluded.size ? await render(excluded, unitOf) : full;
    return { rendered, excluded, total };
}

/**
 * @typedef {object} RenderedPiece
 * @property {string} text
 * @property {Section} section
 * @property {string} container Id of the section whose items hold it.
 * @property {string|null} unit Id of the enclosing droppable section.
 * @property {boolean} [message]
 * @property {string} [inner]
 * @property {boolean} [joined]
 */

/**
 * @param {PlacedNode} root
 * @param {Set<string>} excluded
 * @returns {{ collapse: (node: PlacedNode) => string, outletText: (name: string) => string, rendered: Map<string, string>, shown: (section: Section) => boolean }}
 */
function textCollapser(root, excluded) {
    /** @type {Map<string, PlacedNode>} */
    const outletNodes = new Map();
    /** @type {Map<string, PlacedNode>} */
    const nodes = new Map();
    (function collect(node) {
        nodes.set(node.section.id, node);
        for (const [name, child] of node.outlets) if (!outletNodes.has(name)) outletNodes.set(name, child);
        for (const child of [...node.items, ...node.outlets.values(), ...node.deferred]) if (child !== TEXT) collect(child);
    })(root);

    /** @type {Map<string, string>} */
    const rendered = new Map();

    /** @type {Set<string>} */
    const collapsing = new Set();

    /**
     * @param {string} name
     * @returns {string}
     */
    function outletText(name) {
        const node = outletNodes.get(name);
        if (!node || collapsing.has(node.section.id)) return '';
        return collapse(node);
    }

    /**
     * @param {string} text
     * @returns {string}
     */
    function fillOutlets(text) {
        return text.replace(OUTLET_PATTERN, (_, name) => outletText(name));
    }

    /**
     * @param {string} id
     * @returns {boolean}
     */
    function isEmpty(id) {
        const node = nodes.get(id);
        if (!node || collapsing.has(id)) return true;
        return collapse(node) === '';
    }

    /**
     * @param {Section} section
     * @returns {boolean} whether the render-time remainder of `when` holds
     */
    function shown(section) {
        return !section.when || holds(section.when, isEmpty);
    }

    /**
     * @param {PlacedNode} node
     * @returns {string}
     */
    function collapse(node) {
        const section = node.section;
        if (excluded.has(section.id) || !shown(section)) return '';
        collapsing.add(section.id);

        /** @type {string[]} */
        let parts = [];
        for (const item of node.items) {
            if (item === TEXT) {
                if (typeof section.text === 'string') parts.push(fillOutlets(section.text));
                continue;
            }
            if (excluded.has(item.section.id)) continue;
            parts.push(collapse(item));
        }
        if (section.skipEmpty) parts = parts.filter(p => p !== '');
        if (section.trimEach) parts = parts.map(p => p.trim());
        let text = parts.join(section.join ?? '');
        if (section.compose) {
            const children = new Map(node.items.filter(x => x !== TEXT).map(x => [(x).section.id, (x)]));
            const inner = text;
            text = section.compose({
                inner,
                child: id => {
                    const child = children.get(id);
                    return child && !excluded.has(id) ? (rendered.get(id) ?? collapse(child)) : '';
                },
                outlet: outletText,
            });
            text = fillOutlets(text);
        }
        if (section.trim === 'both') text = text.trim();
        else if (section.trim === 'start') text = text.trimStart();
        collapsing.delete(section.id);
        rendered.set(section.id, text);
        return text;
    }

    return { collapse, outletText, rendered, shown };
}

/**
 * @typedef {object} TextMessageVariant
 * @property {boolean} first
 * @property {boolean} lastUser
 * @property {boolean} continued
 */

/**
 * @param {PlacedNode} root
 * @param {object} options
 * @param {Set<string>} options.excluded
 * @param {Map<string, string>} options.unitOf
 * @param {(section: Section, inner: string, variant: TextMessageVariant) => string} options.formatMessage
 * @param {boolean} [options.lastUserVariant] false when impersonating
 * @returns {{ text: string, pieces: RenderedPiece[], rendered: Map<string, string> }}
 */
export function renderText(root, { excluded, unitOf, formatMessage, lastUserVariant = true }) {
    const { collapse, rendered, shown } = textCollapser(root, excluded);

    /**
     * @param {PlacedNode} node
     * @param {string} container
     * @param {string|null} unit
     * @returns {RenderedPiece[]}
     */
    function pieces(node, container, unit) {
        const section = node.section;
        if (excluded.has(section.id) || !shown(section)) return [];
        const ownUnit = unitOf.get(section.id) ?? unit;
        if (section.role) {
            const inner = collapse(node);
            if (section.skipEmpty && inner === '') return [];
            return [{ text: '', inner, section, container, unit: ownUnit, message: true }];
        }
        if (section.compose || section.join !== undefined || section.trimEach || section.trim) {
            return [{ text: collapse(node), section, container, unit: ownUnit, joined: Boolean(section.joins) }];
        }

        /** @type {RenderedPiece[]} */
        const out = [];
        for (const item of node.items) {
            if (item === TEXT) {
                if (typeof section.text === 'string') {
                    out.push({ text: collapse({ section: { ...section, compose: undefined }, items: [TEXT], outlets: new Map(), deferred: [] }), section, container, unit: ownUnit, joined: Boolean(section.joins) });
                }
                continue;
            }
            out.push(...pieces(item, section.id, ownUnit));
        }
        for (const later of node.deferred) {
            const inserted = pieces(later, section.id, ownUnit);
            if (!inserted.length) continue;
            const n = (later.section.at?.fromEndRendered);
            const itemIndexes = out.map((p, i) => (p.container === section.id && !p.joined ? i : -1)).filter(i => i >= 0);
            const position = n <= 0 || itemIndexes.length === 0 ? out.length : itemIndexes[Math.max(itemIndexes.length - n, 0)];
            out.splice(position, 0, ...inserted);
        }
        rendered.set(section.id, out.map(p => p.text).join(''));
        return out;
    }

    const all = pieces(root, ROOT, null);
    const messages = all.filter(p => p.message);
    const first = messages[0];
    const lastUser = lastUserVariant ? messages.findLast(p => p.section.role === 'user') : undefined;
    for (const piece of messages) {
        piece.text = formatMessage(piece.section, (piece.inner), {
            first: piece === first,
            lastUser: piece === lastUser,
            continued: Boolean(piece.section.continued),
        });
        rendered.set(piece.section.id, piece.text);
    }

    const out = [];

    /** @type {RenderedPiece|null} */
    let item = null;
    for (const piece of all) {
        const joins = piece.joined ? piece.section.joins : undefined;
        if (!joins) {
            out.push(piece);
            item = piece;
            continue;
        }
        let target = item && item.container === piece.container ? item : null;
        if (!target) {
            target = { text: '', section: piece.section, container: piece.container, unit: piece.unit };
            out.push(target);
            item = target;
        }
        const tailIndex = out.length - 1;
        if (joins.trimNewline) out[tailIndex].text = out[tailIndex].text.replace(/\n?$/, '');
        const so = out.slice(out.indexOf(target)).map(p => p.text).join('');
        let prefix = '';
        if (joins.breakBefore && !so.endsWith('\n')) prefix = '\n';
        if (joins.spaceBefore && !/\s/.test(so.slice(-1))) prefix = ' ';
        out.push({ ...piece, text: prefix + piece.text });
    }
    return { text: out.map(p => p.text).join(''), pieces: out, rendered };
}

/**
 * @typedef {object} ChatSpec
 * @property {Section} section
 * @property {Role} role
 * @property {string} content
 * @property {string|null} unit
 */

/**
 * @param {PlacedNode} root
 * @param {object} options
 * @param {Set<string>} options.excluded
 * @param {Map<string, string>} options.unitOf
 * @returns {{ specs: ChatSpec[], rendered: Map<string, string> }}
 */
export function renderChat(root, { excluded, unitOf }) {
    const { collapse, rendered, shown } = textCollapser(root, excluded);

    /** @type {ChatSpec[]} */
    const specs = [];

    /**
     * @param {PlacedNode} node
     * @param {string|null} unit
     */
    function walk(node, unit) {
        const section = node.section;
        if (excluded.has(section.id) || !shown(section)) return;
        const ownUnit = unitOf.get(section.id) ?? unit;
        if (section.role) {
            const content = collapse(node);
            if (section.skipEmpty && content === '') return;
            specs.push({ section, role: section.role, content, unit: ownUnit });
            return;
        }
        for (const item of node.items) {
            if (item === TEXT) {
                if (section.text) specs.push({ section, role: 'system', content: collapse({ section: { ...section, compose: undefined }, items: [TEXT], outlets: new Map(), deferred: [] }), unit: ownUnit });
                continue;
            }
            walk(item, ownUnit);
        }
        for (const later of node.deferred) walk(later, ownUnit);
    }

    walk(root, null);
    return { specs, rendered };
}
