import { createHash } from 'node:crypto';
import {
    empty,
    copy,
    text,
    estimate,
    key,
    clean,
    groups,
    hidden,
    compile,
    eligible,
    editable,
} from './core.mjs';
const hash = (x) =>
    createHash('sha256')
        .update(JSON.stringify(x) ?? '')
        .digest('hex');
const safeEstimate = (x) => Math.max(1, estimate(x));
export const palette = {
    system: 109,
    tools: 147,
    skill: 141,
    query: 117,
    assistant: 215,
    call: 180,
    result: 115,
    summary: 175,
    other: 246,
};
function kind(m, skillCalls) {
    if (m.role === 'user') return /<skill\b|<skill_instructions\b/i.test(text(m)) ? 'skill' : 'query';
    if (m.role === 'toolResult') return skillCalls.has(m.toolCallId) ? 'skill' : 'result';
    if (m.role === 'assistant') return m.content?.some?.((b) => b.type === 'toolCall') ? 'call' : 'assistant';
    if (m.role === 'system') return 'system';
    if (/summary/i.test(m.role + ' ' + (m.customType ?? ''))) return 'summary';
    return 'other';
}
function blockTitle(message, type) {
    if (type === 'result' || (type === 'skill' && message.role === 'toolResult'))
        return (message.toolName ?? 'tool') + ' result';
    if (type === 'call') {
        const calls = message.content.filter((part) => part.type === 'toolCall');
        return 'Call: ' + calls.map((call) => call.name).join(', ');
    }
    if (type === 'summary') return 'Context summary';
    return clean(text(message)).slice(0, 80) || message.role;
}
export function tower(raw, state, { system, tools, model = 'unknown', capacity = 0 } = {}) {
    const turns = groups(raw),
        originals = new Map(),
        active = compile(raw, state),
        skillCalls = new Set();
    for (const turn of turns)
        for (const message of turn.messages) {
            originals.set(message, turn);
            if (message.role === 'assistant')
                for (const b of Array.isArray(message.content) ? message.content : [])
                    if (b.type === 'toolCall' && /SKILL\.md(?:["'\s]|$)/i.test(JSON.stringify(b.arguments)))
                        skillCalls.add(b.id);
        }
    // Reuse compile's exact output order. Map edited messages by their original position, not edited fingerprint.
    const kept = raw.filter((message) => !originals.has(message) || !hidden(originals.get(message), state));
    let cursor = 0;
    const occurrences = new Map();
    const blocks = [],
        add = (id, type, title, payload, extra = {}) =>
            blocks.push({
                id,
                type,
                title: clean(title).slice(0, 120),
                tokens: safeEstimate(payload),
                fingerprint: hash(payload),
                ...extra,
            });
    if (typeof system === 'string' && system.length)
        add('system', 'system', 'System / skill catalog', system, { locked: true });
    if (Array.isArray(tools) && tools.length)
        add('tools', 'tools', tools.map((tool) => tool.name).join(' · '), tools, { locked: true });
    for (const message of active) {
        const synthetic =
            message.role === 'custom' &&
            message.customType === 'visual-context-summary' &&
            message.timestamp === 0 &&
            !raw.includes(message);
        const original = synthetic ? null : kept[cursor++];
        // Pi 1.10 records section patches alongside messages. The effective
        // system prompt and active tools above already represent those patches.
        if (
            message.role === 'system' &&
            !text(message) &&
            typeof system === 'string' &&
            Array.isArray(tools) &&
            (message.sections || message.toolsAdded || message.toolsRemoved)
        )
            continue;
        const turn = original ? originals.get(original) : null;
        const type = kind(message, skillCalls);
        const fingerprint = key(original ?? message);
        const occurrence = occurrences.get(fingerprint) ?? 0;
        occurrences.set(fingerprint, occurrence + 1);
        const id = occurrence ? `${fingerprint}:${occurrence}` : fingerprint;
        const title = blockTitle(message, type);
        add(id, type, title, message, {
            group: turn?.id,
            locked: !turn || turn.protected || state.pinned.includes(turn.id),
            edited: original !== null && original !== message,
            pinned: !!turn && state.pinned.includes(turn.id),
            editable: !!turn && !turn.protected && !state.pinned.includes(turn.id) && editable(message),
        });
    }
    const archived = turns
        .filter((turn) => hidden(turn, state))
        .map((turn) => ({
            id: turn.id,
            title: clean(text(turn.messages[0])).slice(0, 80) || 'Turn',
            tokens: safeEstimate(turn.messages),
            compacted: !!state.compact?.ids.includes(turn.id),
        }));
    return {
        model,
        capacity,
        blocks,
        archived,
        hasImages: active.some(
            (message) =>
                Array.isArray(message.content) && message.content.some((part) => part.type === 'image'),
        ),
        total: blocks.reduce((n, b) => n + b.tokens, 0),
        foundationKnown: typeof system === 'string' && Array.isArray(tools),
    };
}
export function prefix(current, baseline) {
    if (
        !baseline ||
        baseline.model !== current.model ||
        !current.foundationKnown ||
        !baseline.foundationKnown
    )
        return null;
    let n = 0,
        count = 0;
    for (const b of current.blocks) {
        const old = baseline.blocks[count];
        if (!old || old.fingerprint !== b.fingerprint || old.type !== b.type || old.tokens !== b.tokens)
            break;
        n += b.tokens;
        count++;
    }
    return { tokens: n, count };
}
function target(raw, id) {
    const g = groups(raw).find((g) => g.id === id || g.messages.some((m) => key(m) === id));
    if (!g) throw Error('Block is no longer in the native projection');
    return g;
}
export function mutate(raw, state, command) {
    const s = copy(state),
        { action, id, value } = command;
    if (action === 'undoCompact') {
        s.compact = null;
        return s;
    }
    if (action === 'reset') return empty();
    const g = target(raw, id);
    if (g.protected) throw Error('Latest or structurally protected turn');
    if (action === 'pin') {
        s.pinned = s.pinned.includes(g.id) ? s.pinned.filter((x) => x !== g.id) : [...s.pinned, g.id];
        return s;
    }
    if (s.pinned.includes(g.id)) throw Error('Unprotect this turn first');
    if (action === 'hide') {
        if (hidden(g, s)) throw Error('Turn already forgotten');
        s.hidden.push(g.id);
        return s;
    }
    if (action === 'restore') {
        s.hidden = s.hidden.filter((x) => x !== g.id);
        if (s.compact) s.compact.ids = s.compact.ids.filter((x) => x !== g.id);
        return s;
    }
    if (action === 'edit' || action === 'original') {
        const m = g.messages.find((m) => key(m) === id);
        if (!m || !editable(m)) throw Error('Only plain user or tool-result text can be edited');
        if (action === 'original') delete s.edits[id];
        else {
            if (typeof value !== 'string' || Buffer.byteLength(value) > 128 * 1024)
                throw Error('Replacement exceeds 128 KiB or is invalid');
            s.edits[id] = value;
        }
        return s;
    }
    if (action === 'compact') {
        const gs = groups(raw),
            targets = eligible(
                gs,
                s,
                gs.findIndex((x) => x.id === g.id),
            );
        if (
            !targets.length ||
            typeof value !== 'string' ||
            !value.trim() ||
            Buffer.byteLength(value) > 128 * 1024
        )
            throw Error('No eligible turns or invalid summary');
        s.compact = { ids: targets.map((t) => t.id), summary: value, boundary: g.id };
        return s;
    }
    throw Error('Unknown action');
}
export function inspect(raw, state, id, archive = false) {
    // Duplicate blocks are read-only. Their display suffix keeps keyboard
    // navigation and inspection independent of their shared storage key.
    if (!archive && id.includes(':')) {
        const [fingerprint, occurrence] = id.split(':');
        const match = raw.filter((m) => key(m) === fingerprint)[Number(occurrence)];
        if (!match) throw Error('Block is no longer in the native projection');
        return { text: text(match) || JSON.stringify(match.content, null, 2), targets: 0 };
    }
    const system = raw.find((m) => m.role === 'system' && key(m) === id);
    if (system) return { text: text(system) || JSON.stringify(system.sections, null, 2), targets: 0 };
    const g = target(raw, id),
        m = archive ? null : g.messages.find((m) => key(m) === id),
        gs = groups(raw),
        targets = eligible(
            gs,
            state,
            gs.findIndex((x) => x.id === g.id),
        );
    const projected = m && !g.protected && !state.pinned.includes(g.id) ? state.edits[id] : undefined;
    const body = (x) => {
        const calls = Array.isArray(x.content) ? x.content.filter((b) => b.type === 'toolCall') : [];
        return [text(x), calls.length ? JSON.stringify(calls, null, 2) : ''].filter(Boolean).join('\n');
    };
    return {
        text: m ? (projected ?? body(m)) : g.messages.map((x) => `${x.role}: ${body(x)}`).join('\n'),
        original: m ? text(m) : '',
        draft: targets
            .map((t) =>
                t.messages
                    .map((x) => `${x.role}: ${clean(state.edits[key(x)] ?? text(x)).slice(0, 240)}`)
                    .join('\n'),
            )
            .join('\n\n'),
        groupTokens: estimate(g.messages),
        groupCount: g.messages.length,
        targets: targets.length,
    };
}
// Rasterize a fixed token scale at two vertical samples per terminal row. Tiny blocks remain selectable via the list.
export function raster(blocks, capacity, rows) {
    const scale = capacity;
    if (!(scale > 0)) return Array.from({ length: rows }, () => [-1, -1]);
    const ends = [];
    let n = 0;
    for (const b of blocks) {
        n += b.tokens;
        ends.push(n);
    }
    let j = 0;
    const halves = [];
    for (let i = 0; i < rows * 2; i++) {
        const at = ((i + 0.5) * scale) / (rows * 2);
        while (j < ends.length && at >= ends[j]) j++;
        halves.push(j < blocks.length ? j : -1);
    }
    return Array.from({ length: rows }, (_, i) => [
        halves[(rows - 1 - i) * 2 + 1],
        halves[(rows - 1 - i) * 2],
    ]);
}

// The chart always includes all active blocks. Only the labels scroll.
export function towerRows(blocks, capacity, height, selected, forgotten = false) {
    const cells = raster(blocks, forgotten ? 0 : capacity, height);
    const rows = cells.map(([upper, lower]) => ({ upper: blocks[upper], lower: blocks[lower] }));
    const newest = blocks.length - 1;
    const focus = blocks.indexOf(selected);
    const first = Math.max(
        0,
        Math.min(blocks.length - height, (focus < 0 ? newest : focus) - Math.floor(height / 2)),
    );
    const end = Math.min(blocks.length, first + height);
    let tokens = 0,
        bottom = height;
    for (let i = 0; i < end; i++) {
        const block = blocks[i];
        const center = tokens + block.tokens / 2;
        tokens += block.tokens;
        if (i < first) continue;
        const desired =
            forgotten || !capacity ? end - i - 1 : height - 1 - Math.floor((center * height) / capacity);
        bottom = Math.min(bottom - 1, Math.max(end - i - 1, desired));
        rows[bottom].label = block;
    }
    return rows;
}
