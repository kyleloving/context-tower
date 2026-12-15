import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, key, compile, copy } from '../src/core.mjs';
import { tower, prefix, mutate, inspect, raster } from '../src/tower.mjs';
import { serve, request } from '../src/bridge.mjs';
import { mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const u = (s, t) => ({ role: 'user', content: s, timestamp: t });
const a = {
    role: 'assistant',
    timestamp: 2,
    content: [{ type: 'toolCall', id: 'x', name: 'read', arguments: { path: 'a/SKILL.md' } }],
};
const r = {
    role: 'toolResult',
    timestamp: 3,
    toolName: 'read',
    toolCallId: 'x',
    content: [{ type: 'text', text: 'skill instructions' }],
};
const raw = [u('first', 1), a, r, u('second', 4), u('latest', 5)];
const meta = { system: 'system', tools: [{ name: 'read' }], model: 'provider/model', capacity: 1000 };
test('Pi prompt patches are counted once and stay in the outgoing projection', () => {
    const patch = { role: 'system', content: '', sections: { intro: 'system' }, toolsAdded: meta.tools };
    const messages = [patch, ...raw];
    assert.deepEqual(tower(messages, empty(), meta), tower(raw, empty(), meta));
    assert.deepEqual(compile(messages, empty()), messages);
    assert.equal(tower(messages, empty()).blocks[0].type, 'system');
});
test('tower represents logical projection order and classifies skill reads', () => {
    const v = tower(raw, empty(), meta);
    assert.deepEqual(
        v.blocks.map((b) => b.type),
        ['system', 'tools', 'query', 'call', 'skill', 'query', 'query'],
    );
    assert.equal(v.blocks[4].group, key(raw[0]));
    assert.equal(
        v.total,
        v.blocks.reduce((n, b) => n + b.tokens, 0),
    );
});
test('cache prefix shrinks at first changed block and grows on undo', () => {
    const before = copy(raw),
        b = tower(raw, empty(), meta),
        s = mutate(raw, empty(), { action: 'hide', id: key(r) }),
        v = tower(raw, s, meta);
    assert.equal(prefix(v, b).count, 2);
    assert.equal(v.archived.length, 1);
    assert.equal(prefix(tower(raw, empty(), meta), b).tokens, b.total);
    assert.deepEqual(compile(raw, s), raw.slice(3));
    assert.deepEqual(compile(raw, mutate(raw, s, { action: 'restore', id: key(raw[0]) })), raw);
    assert.deepEqual(raw, before);
});
test('tool text edit keeps stable identity but changes fingerprint', () => {
    const b = tower(raw, empty(), meta),
        s = mutate(raw, empty(), { action: 'edit', id: key(r), value: 'short' }),
        v = tower(raw, s, meta);
    assert.equal(v.blocks[4].id, b.blocks[4].id);
    assert.notEqual(v.blocks[4].fingerprint, b.blocks[4].fingerprint);
    assert.equal(prefix(v, b).count, 4);
    assert.equal(compile(raw, s)[2].toolCallId, 'x');
});
test('pin overrides hidden and prevents mutation', () => {
    const s = mutate(raw, empty(), { action: 'pin', id: key(r) });
    assert.throws(() => mutate(raw, s, { action: 'hide', id: key(r) }), /Unpin/);
    assert.throws(() => mutate(raw, s, { action: 'edit', id: key(r), value: 'bad' }), /Unpin/);
    assert.ok(tower(raw, s, meta).blocks[4].pinned);
});
test('latest turn cannot be excluded, edited or compacted', () => {
    for (const action of ['hide', 'edit', 'compact'])
        assert.throws(() => mutate(raw, empty(), { action, id: key(raw.at(-1)), value: 'x' }), /protected/);
});
test('manual compaction boundary matches selected historical turn', () => {
    const s = mutate(raw, empty(), { action: 'compact', id: key(raw[3]), value: 'reviewed summary' }),
        v = tower(raw, s, meta);
    assert.equal(s.compact.ids.length, 2);
    assert.deepEqual(
        v.blocks.map((b) => b.type),
        ['system', 'tools', 'summary', 'query'],
    );
    assert.equal(v.archived.length, 2);
    assert.deepEqual(compile(raw, mutate(raw, s, { action: 'undoCompact' })), raw);
});
test('model changes and unknown foundations invalidate estimates', () => {
    const b = tower(raw, empty(), meta);
    assert.equal(prefix(tower(raw, empty(), { ...meta, model: 'other' }), b), null);
    assert.equal(prefix(tower(raw, empty(), { ...meta, system: undefined }), b), null);
    assert.equal(prefix(b, null), null);
});
test('system or tool changes invalidate expected prefix at corresponding block', () => {
    const b = tower(raw, empty(), meta);
    assert.equal(prefix(tower(raw, empty(), { ...meta, system: 'new' }), b).count, 0);
    assert.equal(prefix(tower(raw, empty(), { ...meta, tools: [{ name: 'write' }] }), b).count, 1);
});
test('raster is bottom anchored and proportional at half-cell resolution', () => {
    assert.deepEqual(raster([{ tokens: 2 }, { tokens: 4 }], 8, 4), [
        [-1, -1],
        [1, 1],
        [1, 1],
        [0, 0],
    ]);
    assert.deepEqual(raster([{ tokens: 10 }], 4, 2), [
        [0, 0],
        [0, 0],
    ]);
});
test('inspection returns editable projection and compaction preview', () => {
    const s = mutate(raw, empty(), { action: 'edit', id: key(r), value: 'short' }),
        i = inspect(raw, s, key(r));
    assert.equal(i.text, 'short');
    assert.equal(i.original, 'skill instructions');
    assert.equal(i.targets, 1);
    assert.match(i.draft, /short/);
});
test('duplicate replies stay navigable without targeting the wrong turn', () => {
    const reply = { role: 'assistant', content: 'ok', timestamp: 2 };
    const messages = [u('first', 1), reply, u('second', 3), copy(reply), u('next', 5)];
    const { blocks } = tower(messages, empty());
    assert.equal(new Set(blocks.map((b) => b.id)).size, blocks.length);
    assert.ok(blocks.every((b) => b.locked));
    for (const b of [blocks[1], blocks[3]]) {
        assert.equal(inspect(messages, empty(), b.id).text, 'ok');
        assert.throws(() => mutate(messages, empty(), { action: 'hide', id: b.id }));
    }
});

const unixOnly = { skip: process.platform === 'win32' && 'Requires Unix socket ownership and permissions' };
test('private socket request round trip and error propagation', unixOnly, async () => {
    const d = mkdtempSync(join(tmpdir(), 'tower-test-')),
        p = join(d, 's');
    let stop;
    try {
        stop = serve(p, (r) => {
            if (r.action === 'bad') throw Error('rejected');
            return { echo: r.action };
        });
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(await request(p, { action: 'view' }), { echo: 'view' });
        await assert.rejects(request(p, { action: 'bad' }), /rejected/);
    } finally {
        stop?.();
        rmSync(d, { recursive: true, force: true });
    }
});
test('bridge refuses public directory', unixOnly, () => {
    const d = mkdtempSync(join(tmpdir(), 'tower-test-'));
    try {
        chmodSync(d, 0o755);
        assert.throws(() => serve(join(d, 's'), () => {}), /private/);
    } finally {
        rmSync(d, { recursive: true, force: true });
    }
});
