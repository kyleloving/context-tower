import { createHash } from 'node:crypto';
export const empty = () => ({
    version: 1,
    hidden: [],
    pinned: [],
    edits: {},
    compact: null,
    skills: {},
    tools: null,
});
export const copy = (x) => structuredClone(x);
export const text = (m) =>
    typeof m?.content === 'string'
        ? m.content
        : Array.isArray(m?.content)
          ? m.content
                .filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('\n')
          : m?.summary || '';
export const estimate = (x) =>
    Math.ceil(Buffer.byteLength(typeof x === 'string' ? x : (JSON.stringify(x) ?? ''), 'utf8') / 4);
export const key = (m) =>
    createHash('sha256')
        .update(JSON.stringify([m.role, m.timestamp, m.content, m.toolCallId, m.customType, m.summary]))
        .digest('hex');
export const clean = (s) =>
    String(s)
        .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
export function groups(messages) {
    const out = [];
    let g;
    for (const m of messages) {
        if (m.role === 'system') continue;
        if (m.role === 'user' || !g) {
            g = { id: key(m), messages: [], protected: m.role !== 'user' };
            out.push(g);
        }
        g.messages.push(m);
    }
    // Both message IDs and call IDs must identify one owner. If the history
    // is ambiguous, keep all affected turns intact.
    const calls = new Map(),
        owners = new Map();
    function record(map, id, turn) {
        const previous = map.get(id);
        if (previous) {
            previous.protected = true;
            turn.protected = true;
        }
        map.set(id, turn);
    }
    for (const a of out) {
        for (const m of a.messages) {
            record(owners, key(m), a);
            if (m.role === 'assistant' && Array.isArray(m.content))
                for (const b of m.content) if (b.type === 'toolCall' && b.id) record(calls, b.id, a);
        }
    }
    for (const a of out)
        for (const m of a.messages)
            if (m.role === 'toolResult') {
                const owner = calls.get(m.toolCallId);
                if (owner && owner !== a) {
                    owner.protected = true;
                    a.protected = true;
                } else if (!owner) a.protected = true;
            }
    if (out.length) out[out.length - 1].protected = true;
    return out;
}
export const hidden = (g, s) =>
    !g.protected && !s.pinned.includes(g.id) && (s.hidden.includes(g.id) || s.compact?.ids.includes(g.id));
export const editable = (m) =>
    ['user', 'toolResult'].includes(m.role) &&
    (typeof m.content === 'string' ||
        (Array.isArray(m.content) && m.content.every((b) => b.type === 'text')));
function editMessage(m, s) {
    const value = s.edits[key(m)];
    if (typeof value !== 'string' || !editable(m)) return m;
    return { ...m, content: typeof m.content === 'string' ? value : [{ type: 'text', text: value }] };
}
export function compile(messages, s) {
    const gs = groups(messages),
        drop = new Set(),
        changed = new Map();
    for (const g of gs) {
        if (hidden(g, s)) g.messages.forEach((m) => drop.add(m));
        else if (!g.protected && !s.pinned.includes(g.id))
            g.messages.forEach((m) => changed.set(m, editMessage(m, s)));
    }
    // Preserve all systems and unrecognized prefix; inject only when covered turns are actually removed.
    const covered = gs.some((g) => hidden(g, s) && s.compact?.ids.includes(g.id));
    let out = messages.filter((m) => !drop.has(m)).map((m) => changed.get(m) || m);
    if (covered && s.compact?.summary) {
        const i = out.findIndex((m) => m.role === 'user');
        if (i >= 0)
            out.splice(i, 0, {
                role: 'custom',
                customType: 'visual-context-summary',
                content: '[User-reviewed context summary of earlier turns]\n' + s.compact.summary,
                display: false,
                timestamp: 0,
            });
    }
    return out;
}
export function eligible(gs, s, index) {
    return gs
        .slice(0, index + 1)
        .filter((g) => !g.protected && !s.pinned.includes(g.id) && !s.hidden.includes(g.id));
}
export function skillOptions(options, state, read) {
    if (!Array.isArray(options?.skills)) return false;
    const loaded = [];
    const selected = options.skills.filter(
        (skill) => state.skills[skill.filePath ?? skill.path ?? skill.name] !== 'off',
    );
    for (const skill of selected) {
        const path = skill.filePath ?? skill.path;
        if (state.skills[path ?? skill.name] === 'loaded' && path)
            loaded.push({ name: skill.name, path, body: read(path) });
    }
    options.skills = selected;
    if (loaded.length || options.sections?.['visual-context-skills'] !== undefined) {
        options.sections ??= {};
        options.sections['visual-context-skills'] = loaded.length
            ? loaded.map((x) => `Skill: ${x.name}\nPath: ${x.path}\n${x.body}`).join('\n\n')
            : '';
    }
    return true;
}
