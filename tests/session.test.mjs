import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, key } from '../src/core.mjs';
import { entryType, changes, replay, reconcile } from '../src/session.mjs';

function entry(before, after, name) {
    const data = JSON.parse(JSON.stringify(changes(before, after, name)));
    return { type: 'custom', customType: entryType, data };
}

test('legacy history and snapshots replay with independent branch changes', () => {
    const old = { ...empty(), edits: { a: 'old' }, pinned: ['a'] };
    const saved = [{ name: 'original', state: empty() }];
    const history = [
        { type: 'custom', customType: 'visual-context-manager/v1', data: { state: old, snapshots: saved } },
    ];
    const edited = { ...old, edits: { a: 'new' }, tools: ['read'], skills: { guide: 'off' } };
    const first = entry(old, edited, 'before edit');
    const branch = [...history, first, entry(edited, empty(), 'before reset')];
    const result = replay(branch);
    assert.deepEqual(result.state, empty());
    assert.deepEqual(
        result.snapshots.map((s) => s.state),
        [empty(), old, edited],
    );
    assert.deepEqual(replay([...history, first]).state, edited);
    assert.deepEqual(replay(history), { state: old, snapshots: saved });
});

test('large text is stored once across snapshots and unrelated changes', () => {
    const body = 'x'.repeat(128 * 1024);
    const initial = {
        ...empty(),
        edits: { a: body },
        compact: { ids: ['a', 'b'], boundary: 'b', summary: body },
    };
    const branch = [entry(empty(), initial)];
    let current = initial;
    for (let i = 0; i < 100; i++) {
        const next = { ...current, pinned: i % 2 ? [] : ['c'] };
        branch.push(entry(current, next, i % 20 === 0 ? 'checkpoint ' + i : undefined));
        current = next;
    }
    const partial = { ...current, compact: { ...current.compact, ids: ['b'] } };
    branch.push(entry(current, partial));
    assert.ok(JSON.stringify(branch.slice(1)).length < 12000);
    assert.deepEqual(replay(branch).state, partial);
    assert.equal(replay(branch).snapshots.length, 5);
});

test('reconciliation only removes settings absent from the native branch', () => {
    const messages = [{ role: 'user', content: 'retained', timestamp: 12 }];
    const id = key(messages[0]);
    const state = {
        ...empty(),
        hidden: ['lost'],
        pinned: [id, 'lost'],
        edits: { [id]: 'keep', lost: 'remove' },
        compact: { ids: ['lost'], summary: 'stale', boundary: 'lost' },
    };
    assert.deepEqual(reconcile(state, messages), { ...empty(), pinned: [id], edits: { [id]: 'keep' } });
    assert.equal(state.pinned.length, 2);
});
