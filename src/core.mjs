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
// Price plain text, not local bookkeeping, escaped JSON or encoded image bytes.
// Image tokenization depends on the model and dimensions, so it stays unknown.
export function estimate(value) {
    if (Array.isArray(value)) return value.reduce((n, part) => n + estimate(part), 0);
    if (value?.type === 'image') return 0;
    if (value?.type === 'text') return estimate(value.text);
    if (value?.role && value.content !== undefined)
        return 4 + estimate(value.content) + estimate(value.sections) + estimate(value.toolsAdded);
    const payload = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
    return Math.ceil(Buffer.byteLength(payload, 'utf8') / 4);
}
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
    let turn;
    for (const message of messages) {
        if (message.role === 'system') continue;
        if (message.role === 'user' || !turn) {
            turn = { id: key(message), messages: [], protected: message.role !== 'user' };
            out.push(turn);
        }
        turn.messages.push(message);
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
    for (const group of out) {
        for (const message of group.messages) {
            record(owners, key(message), group);
            if (message.role === 'assistant' && Array.isArray(message.content))
                for (const part of message.content)
                    if (part.type === 'toolCall' && part.id) record(calls, part.id, group);
        }
    }
    for (const group of out)
        for (const message of group.messages)
            if (message.role === 'toolResult') {
                const owner = calls.get(message.toolCallId);
                if (owner && owner !== group) {
                    owner.protected = true;
                    group.protected = true;
                } else if (!owner) group.protected = true;
            }
    if (out.length) out[out.length - 1].protected = true;
    return out;
}
export const hidden = (turn, state) =>
    !turn.protected &&
    !state.pinned.includes(turn.id) &&
    (state.hidden.includes(turn.id) || state.compact?.ids.includes(turn.id));
export const editable = (message) =>
    ['user', 'toolResult'].includes(message.role) &&
    (typeof message.content === 'string' ||
        (Array.isArray(message.content) && message.content.every((part) => part.type === 'text')));
function editMessage(message, state) {
    const value = state.edits[key(message)];
    if (typeof value !== 'string' || !editable(message)) return message;
    return {
        ...message,
        content: typeof message.content === 'string' ? value : [{ type: 'text', text: value }],
    };
}
export function compile(messages, state) {
    const turns = groups(messages),
        drop = new Set(),
        changed = new Map();
    for (const turn of turns) {
        if (hidden(turn, state)) turn.messages.forEach((message) => drop.add(message));
        else if (!turn.protected && !state.pinned.includes(turn.id))
            turn.messages.forEach((message) => changed.set(message, editMessage(message, state)));
    }
    // Preserve all systems and unrecognized prefix; inject only when covered turns are actually removed.
    const covered = turns.some((turn) => hidden(turn, state) && state.compact?.ids.includes(turn.id));
    const out = messages
        .filter((message) => !drop.has(message))
        .map((message) => changed.get(message) || message);
    if (covered && state.compact?.summary) {
        const i = out.findIndex((message) => message.role === 'user');
        if (i >= 0)
            out.splice(i, 0, {
                role: 'custom',
                customType: 'visual-context-summary',
                content: '[User-reviewed context summary of earlier turns]\n' + state.compact.summary,
                display: false,
                timestamp: 0,
            });
    }
    return out;
}
export function eligible(turns, state, index) {
    return turns
        .slice(0, index + 1)
        .filter(
            (turn) => !turn.protected && !state.pinned.includes(turn.id) && !state.hidden.includes(turn.id),
        );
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
