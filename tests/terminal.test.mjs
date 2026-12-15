import test from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { empty, key } from '../src/core.mjs';
import { inspect, mutate, tower } from '../src/tower.mjs';
import { render } from '../src/terminal.mjs';

const raw = Array.from({ length: 40 }, (_, timestamp) => ({
    role: 'user',
    content: 'Message ' + timestamp,
    timestamp,
}));
const sel = key(raw[4]);
const v = tower(raw, empty(), { capacity: 2000 });
const screen = (opts) => {
    const { frame, hits } = render({ v, demo: true, sel, w: 80, h: 24, ...opts });
    return { rows: stripVTControlCharacters(frame).split('\r\n'), hits };
};

test('the selected row stays visible without overflowing the pane', () => {
    for (const w of [16, 20, 24, 28, 40, 71, 72, 80, 120]) {
        for (const h of [10, 16, 17, 24, 50]) {
            const { rows, hits } = screen({ w, h });
            assert.equal(rows.length, h);
            assert.ok(
                rows.every((r) => r.length === w),
                w + 'x' + h,
            );
            const selected = [...hits].find(([, id]) => id === sel);
            assert.match(rows[selected[0] - 1], />/);
            assert.match(rows.at(-1), /\?/);
        }
    }
});

test('wide preview, empty archive and confirmation are visible', () => {
    assert.match(screen({ preview: 'Full preview' }).rows.join(''), /Full preview/);
    assert.match(screen({ archive: true }).rows.join(''), /No forgotten turns/);
    assert.match(screen({ w: 20, confirm: { action: 'hide' } }).rows.at(-2), /f Forget again/);
});

test('reader clamps scrolling and strips terminal control characters', () => {
    const reader = { title: 'Test', text: 'top\n'.repeat(24) + '\x1b[2Jbottom', offset: 100 };
    const { rows } = screen({ reader });
    assert.match(rows.at(-3), /bottom/);
    assert.equal(reader.offset, 5);
    assert.doesNotMatch(rows.join(''), /\x1b/);
});

test('pinning shows the original in both the list and reader', () => {
    const state = mutate(raw, empty(), { action: 'edit', id: sel, value: 'replacement' });
    const pinned = mutate(raw, state, { action: 'pin', id: sel });
    assert.equal(inspect(raw, state, sel).text, 'replacement');
    assert.equal(inspect(raw, pinned, sel).text, raw[4].content);
    assert.equal(tower(raw, pinned).blocks[4].edited, false);
});
