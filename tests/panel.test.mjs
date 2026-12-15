import test from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters as strip } from 'node:util';
import { allocate, createPanel, meter } from '../src/panel.mjs';

test('the meter keeps a fixed width for streaming, overflow and unknown capacity', () => {
    const blocks = Array.from({ length: 100 }, () => ({ type: 'query', tokens: 1 }));
    for (const capacity of [0, 50, 120, 4096]) {
        assert.equal(strip(meter(blocks, capacity, 30, 20)).length, 30);
    }
    assert.equal(strip(meter([], 0, 30)), '┄'.repeat(30));
});

test('tower gives tiny blocks a row and allocates remaining height by size', () => {
    const blocks = [1, 8, 1].map((tokens) => ({ tokens }));
    assert.deepEqual(
        allocate(blocks, 13, 0).map((x) => x.rows),
        [2, 9, 2],
    );
    assert.equal(allocate(blocks, 1, 2)[0].b, blocks[2]);
});

function fixture() {
    const editor = { focused: true };
    const tui = {
        terminal: { rows: 26 },
        target: editor,
        requestRender() {},
        getFocusedComponent() {
            return this.target;
        },
        setFocus(next) {
            this.target.focused = false;
            this.target = next;
            next.focused = true;
        },
    };
    const calls = [];
    const view = {
        revision: 'rev',
        total: 120,
        capacity: 2000,
        archived: [],
        blocks: [
            { id: 'old', type: 'query', title: 'Earlier prompt', group: 'old', editable: true, tokens: 100 },
            { id: 'new', type: 'query', title: 'Latest prompt', group: 'new', locked: true, tokens: 20 },
        ],
    };
    const panel = createPanel(
        tui,
        {},
        (req) => {
            if (req.action !== 'view') calls.push(req);
            return view;
        },
        {
            matchesKey: (data, key) => key === data,
            visibleWidth: (s) => strip(s).length,
            truncateToWidth: (s, n) => strip(s).slice(0, n),
            wrapTextWithAnsi: (s) => s.split('\n'),
        },
    );
    return { tui, panel, editor, calls, view };
}

test('native tower protects the newest message and returns focus to Pi', () => {
    const { panel, tui, editor, calls } = fixture();
    panel.toggle();
    panel.handleInput('x');
    panel.handleInput('x');
    assert.equal(calls.length, 0);
    panel.handleInput('escape');
    assert.equal(tui.target, editor);
    panel.dispose();
});

test('reader and help ignore turn actions and cancel pending confirmation', () => {
    const { panel, calls } = fixture();
    panel.toggle();
    panel.handleInput('down');
    for (const key of ['x', '?', 'p', 'u', 'x', 'escape', 'x', 'v', 'p', 'x', 'escape', 'x']) {
        panel.handleInput(key);
    }
    assert.deepEqual(
        calls.map((req) => req.action),
        ['inspect'],
    );
    panel.dispose();
});

test('mouse selection previews prefix impact before submitting a revision-bound edit', () => {
    const { panel, calls, view } = fixture();
    view.prefix = { count: 1, tokens: 100 };
    const rows = panel.render(33).map(strip);
    assert.equal(rows.length, 26);
    const y = rows.findIndex((s) => s.includes('You') && s.includes('100'));
    assert.ok(y > 0);
    panel.handleMouse({ type: 'click', button: 'left', x: 4, y });
    panel.handleInput('x');
    assert.equal(calls.length, 0);
    assert.match(panel.render(33).map(strip).join('\n'), /prefix −100/);
    panel.handleInput('x');
    assert.deepEqual(calls, [{ action: 'hide', id: 'old', revision: 'rev', archive: false }]);
    panel.dispose();
});
