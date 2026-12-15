import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, groups, compile, key, eligible, skillOptions, copy, clean } from '../src/core.mjs';
const u = (text, t) => ({ role: 'user', content: text, timestamp: t });
const a = (id, t) => ({
    role: 'assistant',
    content: [{ type: 'toolCall', id, name: 'read', arguments: { path: 'a' } }],
    timestamp: t,
});
const r = (id, t) => ({
    role: 'toolResult',
    toolCallId: id,
    content: [{ type: 'text', text: 'result' }],
    timestamp: t,
});
const sample = () => [u('first', 1), a('x', 2), r('x', 3), u('second', 4), u('latest', 5)];
test('identity projection retains every message', () => {
    const m = sample();
    assert.deepEqual(compile(m, empty()), m);
});
test('hide whole turn, including tool pair, without mutation', () => {
    const m = sample(),
        s = empty(),
        before = copy(m);
    s.hidden = [groups(m)[0].id];
    assert.deepEqual(compile(m, s), m.slice(3));
    assert.deepEqual(m, before);
});
test('latest turn cannot be hidden', () => {
    const m = sample(),
        s = empty();
    s.hidden = [key(m.at(-1))];
    assert.deepEqual(compile(m, s), m);
});
test('pin overrides exclusion and edits', () => {
    const m = sample(),
        s = empty();
    s.hidden = [key(m[0])];
    s.pinned = [key(m[0])];
    s.edits[key(m[0])] = 'changed';
    assert.deepEqual(compile(m, s), m);
});
test('edit user and tool text, keep tool metadata', () => {
    const m = sample(),
        s = empty();
    s.edits[key(m[0])] = 'new';
    s.edits[key(m[2])] = 'short';
    const out = compile(m, s);
    assert.equal(out[0].content, 'new');
    assert.equal(out[2].content[0].text, 'short');
    assert.equal(out[2].toolCallId, 'x');
    assert.equal(m[0].content, 'first');
    const plain = [m[0], m[1], { ...m[2], content: 'result' }, ...m.slice(3)];
    s.edits[key(plain[2])] = 'short';
    assert.equal(compile(plain, s)[2].content, 'short');
});
test('assistant tool call edits ignored', () => {
    const m = sample(),
        s = empty();
    s.edits[key(m[1])] = 'bad';
    assert.deepEqual(compile(m, s), m);
});
test('cross-turn tool pair locked', () => {
    const m = [u('first', 1), a('x', 2), u('steer', 3), r('x', 4), u('next', 5)],
        s = empty();
    s.hidden = groups(m).map((g) => g.id);
    assert.deepEqual(compile(m, s), m);
});
test('compaction is reversible, summary inserted once', () => {
    const m = sample(),
        s = empty();
    s.compact = { ids: eligible(groups(m), s, 1).map((g) => g.id), summary: 'earlier summary' };
    const out = compile(m, s);
    assert.equal(out.length, 2);
    assert.equal(out[0].role, 'custom');
    assert.match(out[0].content, /earlier summary/);
    s.compact = null;
    assert.deepEqual(compile(m, s), m);
});
test('unknown/compacted target does not inject stale summary', () => {
    const s = empty();
    s.compact = { ids: ['missing'], summary: 'stale' };
    assert.deepEqual(compile([u('latest', 1)], s), [u('latest', 1)]);
});
test('system messages survive', () => {
    const m = [{ role: 'system', content: 'protected' }, ...sample()],
        s = empty();
    s.hidden = [key(m[1])];
    assert.equal(compile(m, s)[0], m[0]);
});
test('duplicate anchors protected', () => {
    const m = [u('same', 1), u('same', 1), u('next', 2)],
        s = empty();
    s.hidden = [key(m[0])];
    assert.deepEqual(compile(m, s), m);
});
test('reused tool call IDs protect both owners', () => {
    const m = [u('first', 1), a('id', 2), r('id', 3), u('second', 4), a('id', 5), r('id', 6), u('next', 7)];
    assert.ok(groups(m).every((turn) => turn.protected));
});
test('skill options filter and inject exact instructions', () => {
    const s = empty();
    s.skills = { '/a': 'off', '/b': 'loaded' };
    const o = {
        skills: [
            { name: 'a', filePath: '/a' },
            { name: 'b', filePath: '/b' },
        ],
        sections: {},
    };
    assert.ok(skillOptions(o, s, (p) => 'content ' + p));
    assert.deepEqual(
        o.skills.map((x) => x.name),
        ['b'],
    );
    assert.match(o.sections['visual-context-skills'], /content \/b/);
});
test('skill loading errors leave original options intact', () => {
    const s = empty();
    s.skills = { '/a': 'off', '/b': 'loaded' };
    const o = {
        skills: [
            { name: 'a', filePath: '/a' },
            { name: 'b', filePath: '/b' },
        ],
        sections: {},
    };
    assert.throws(() =>
        skillOptions(o, s, () => {
            throw Error('missing');
        }),
    );
    assert.equal(o.skills.length, 2);
});
test('terminal control sequences removed', () => assert.equal(clean('a\x1b[31mb\n'), 'a [31mb'));
