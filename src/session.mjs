import { empty, copy, groups, key } from './core.mjs';

export const entryType = 'context-tower/v2';
const legacyType = 'visual-context-manager/v1';

// Snapshots capture the state *before* a change. Restoring a snapshot can
// therefore save a rollback point in the same append, without copying its text.
export function changes(before, after, snapshotName) {
    const patch = {};
    for (const field of ['hidden', 'pinned', 'skills', 'tools']) {
        if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) patch[field] = after[field];
    }
    const edits = {};
    for (const id of new Set([...Object.keys(before.edits), ...Object.keys(after.edits)])) {
        if (before.edits[id] !== after.edits[id]) edits[id] = after.edits[id] ?? null;
    }
    if (Object.keys(edits).length) patch.edits = edits;
    if (!after.compact && before.compact) patch.compact = null;
    if (after.compact) {
        const compact = {};
        for (const field of ['ids', 'boundary', 'summary']) {
            if (JSON.stringify(before.compact?.[field]) !== JSON.stringify(after.compact[field]))
                compact[field] = after.compact[field];
        }
        if (Object.keys(compact).length) patch.compact = compact;
    }
    return copy(snapshotName ? { snapshotName, patch } : { patch });
}

export function replay(branch) {
    let state = empty(),
        snapshots = [];
    for (const entry of branch) {
        if (entry.type !== 'custom') continue;
        const { customType, data } = entry;
        if (customType === legacyType && data?.state?.version === 1) {
            state = copy(data.state);
            snapshots = copy(data.snapshots ?? []);
            continue;
        }
        if (customType !== entryType || !data?.patch) continue;
        if (data.snapshotName) snapshots.push({ name: data.snapshotName, state: copy(state) });
        const patch = data.patch;
        for (const field of ['hidden', 'pinned', 'skills', 'tools']) {
            if (Object.hasOwn(patch, field)) state[field] = copy(patch[field]);
        }
        for (const [id, value] of Object.entries(patch.edits ?? {})) {
            if (value === null) delete state.edits[id];
            else if (typeof value === 'string') state.edits[id] = value;
        }
        if (Object.hasOwn(patch, 'compact'))
            state.compact = patch.compact === null ? null : { ...state.compact, ...copy(patch.compact) };
    }
    return { state, snapshots };
}

// Only reconcile against the native session, never a filtered provider request.
export function reconcile(state, messages) {
    const turns = new Set(groups(messages).map((turn) => turn.id));
    const present = (id) => turns.has(id);
    const ids = new Set(messages.map(key));
    const next = copy(state);
    next.hidden = state.hidden.filter(present);
    next.pinned = state.pinned.filter(present);
    for (const id of Object.keys(next.edits)) if (!ids.has(id)) delete next.edits[id];
    if (next.compact) {
        next.compact.ids = next.compact.ids.filter(present);
        if (!next.compact.ids.length) next.compact = null;
        else if (!present(next.compact.boundary)) next.compact.boundary = next.compact.ids.at(-1);
    }
    return next;
}
