import test from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters as strip } from 'node:util';
import { towerRows } from '../src/tower.mjs';
import { createPanel, meter } from '../src/panel.mjs';

test('the meter keeps a fixed width for streaming, overflow and unknown capacity', () => {
    const blocks = Array.from({ length: 100 }, () => ({ type: 'query', tokens: 1 }));
    for (const capacity of [0, 50, 120, 4096]) {
        assert.equal(strip(meter(blocks, capacity, 30, 20)).length, 30);
    }
    assert.equal(strip(meter([], 0, 30)), '┄'.repeat(30));
});

test('tower leaves three quarters of a 1000-token window empty at 250 tokens', () => {
    const blocks = [{ tokens: 100 }, { tokens: 150 }];
    const rows = towerRows(blocks, 1000, 20);
    assert.equal(rows.filter((row) => row.upper || row.lower).length, 5);
    assert.equal(rows.at(-1).lower, blocks[0]);
    assert.equal(rows[15].upper, blocks[1]);
});
test('scrolling labels never rescales the chart or hides the selected label', () => {
    const blocks = Array.from({ length: 30 }, () => ({ tokens: 1 }));
    const chart = (selected) => towerRows(blocks, 600, 10, selected);
    const bars = (rows) => rows.map(({ upper, lower }) => [upper, lower]);
    for (const block of blocks) {
        assert.ok(chart(block).some((r) => r.label === block));
        assert.deepEqual(bars(chart(block)), bars(chart()));
    }
    assert.ok(towerRows(blocks, 0, 10).every((row) => !row.lower && !row.upper));
    assert.equal(towerRows(blocks, 10, 5)[0].upper, blocks[9]);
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
    panel.handleInput('f');
    panel.handleInput('f');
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
    panel.handleMouse({ type: 'click', button: 'left', x: 7, y });
    panel.handleInput('f');
    assert.equal(calls.length, 0);
    assert.match(panel.render(33).map(strip).join('\n'), /Est. prefix loss 100/);
    panel.handleInput('f');
    assert.deepEqual(calls, [{ action: 'hide', id: 'old', revision: 'rev', archive: false }]);
    panel.dispose();
});

test('standard width keeps all selected block actions visible', () => {
    const { panel } = fixture();
    panel.toggle();
    panel.handleInput('down');
    const screen = panel.render(33).map(strip).join('\n');
    assert.match(screen, /Enter Inspect  p Protect/);
    assert.match(screen, /f Forget  e Edit  s Summarize/);
    assert.match(screen, /Turn · 1 msg · 100 tokens/);
    panel.dispose();
});

test('clicking Tab and Enter preserves forgotten order and inspects the selected block', () => {
    const { panel, view, calls } = fixture();
    view.archived = [...view.blocks];
    panel.toggle();
    function click(label) {
        const rows = panel.render(33).map(strip);
        const y = rows.findIndex((line) => line.includes(label));
        assert.ok(y >= 0, label);
        panel.handleMouse({ type: 'click', button: 'left', x: 3, y });
    }
    click('Tab Forgotten');
    const first = panel.render(33).map(strip);
    assert.match(first.join(' '), /FORGOTTEN/);
    assert.deepEqual(panel.render(33).map(strip), first);
    click('Enter Inspect');
    assert.deepEqual(calls, [{ action: 'inspect', id: 'old', revision: 'rev', archive: true }]);
    panel.dispose();
});
