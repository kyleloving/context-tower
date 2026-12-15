import { clean, estimate, text } from './core.mjs';
import { palette } from './tower.mjs';

const names = {
    system: 'System',
    tools: 'Tool definitions',
    query: 'You',
    assistant: 'Assistant',
    result: 'Result',
    call: 'Tool call',
    summary: 'Summary',
    skill: 'Skill',
};
const fmt = (n) => (n == null ? '—' : n < 1000 ? String(n) : Number((n / 1000).toFixed(1)) + 'k');
const color = (s, c, bold = false) => '\x1b[' + (bold ? '1;' : '') + '38;5;' + c + 'm' + s + '\x1b[0m';
const accent = 122,
    muted = 246,
    white = 254,
    gold = 222;

// Round cumulative boundaries so many tiny messages cannot overflow the meter.
export function meter(blocks, capacity, width, live = 0) {
    if (!capacity) return color('┄'.repeat(width), 240);
    let used = 0,
        filled = 0,
        bar = '';
    function segment(tokens, type) {
        used += tokens;
        const end = Math.min(width, Math.round((width * used) / capacity));
        if (end > filled) bar += color('━'.repeat(end - filled), palette[type] ?? muted);
        filled = end;
    }
    for (const block of blocks) segment(block.tokens, block.type);
    segment(live, 'assistant');
    return bar + color('━'.repeat(width - filled), 239);
}

// Keep small blocks clickable. Distribute remaining rows by token count.
export function allocate(items, height, selected) {
    const start = Math.max(0, Math.min(selected - Math.floor(height / 2), items.length - height));
    const shown = items.slice(start, start + height);
    const total = shown.reduce((sum, b) => sum + b.tokens, 0) || 1;
    let sum = 0,
        used = 0;
    return shown.map((b) => {
        sum += b.tokens;
        const end = Math.round(((height - shown.length) * sum) / total);
        const rows = 1 + end - used;
        used = end;
        return { b, rows };
    });
}

export function createPanel(tui, ui, handle, kit) {
    const { matchesKey, visibleWidth, truncateToWidth, wrapTextWithAnsi } = kit;
    let v,
        selected,
        previous,
        stream,
        timer,
        disposed = false,
        archive = false,
        dirty = false;
    let note = '',
        confirm,
        reader,
        editing = false;
    const hits = new Map();
    const list = () => (archive ? v.archived : [...v.blocks].reverse());
    const current = () => list().find((b) => b.id === selected) ?? list()[0];
    const redraw = () => tui.requestRender();
    function refresh() {
        if (disposed) return;
        try {
            const next = handle({ action: 'view' });
            if (v?.revision !== next.revision) {
                confirm = undefined;
                reader = undefined;
                note = '';
            }
            v = next;
            if (!panel.focused) selected = undefined;
        } catch (e) {
            note = e.message;
        }
        redraw();
    }
    function update(event, message) {
        if (disposed) return;
        if (event === 'message_update' && message?.role === 'assistant') stream = message;
        if (['message_end', 'agent_end', 'session_tree'].includes(event)) stream = undefined;
        // Avoid hashing all of history for each streamed token.
        if (event !== 'message_update') dirty = true;
        if (!timer)
            timer = setTimeout(() => {
                timer = undefined;
                if (dirty) refresh();
                else redraw();
                dirty = false;
            }, 120);
    }
    function clear() {
        reader = confirm = undefined;
        note = '';
    }
    function focus() {
        if (panel.focused) return;
        previous = tui.getFocusedComponent();
        tui.setFocus(panel);
        refresh();
    }
    function back() {
        clear();
        archive = false;
        selected = undefined;
        if (panel.focused) tui.setFocus(previous);
        redraw();
    }
    function move(delta) {
        if (reader) reader.offset = Math.max(0, reader.offset + delta);
        else {
            const items = list();
            const i = Math.max(
                0,
                items.findIndex((b) => b.id === selected),
            );
            selected = items[Math.max(0, Math.min(items.length - 1, i + delta))]?.id;
            clear();
        }
        redraw();
    }
    async function act(key) {
        if (editing || disposed) return;
        if (key === 'esc') {
            if (reader || confirm) {
                clear();
                redraw();
            } else back();
            return;
        }
        if (!v) return;
        if (reader) {
            if (key === 'v' || key === '?') {
                clear();
                redraw();
            }
            return;
        }
        if (key === 'tab') {
            archive = !archive;
            selected = undefined;
            clear();
            redraw();
            return;
        }
        const b = current();
        if (key === '?') {
            clear();
            reader = {
                offset: 0,
                text: 'Context controls\n\n↑ ↓   Select or scroll\nEnter   Inspect\nEsc   Back to Pi\nTab   Archive / active\np   Pin original / unpin\nx   Hide turn\nr   Restore turn\ne   Edit text\no   Restore original\nc   Compact through turn\nu   Undo\n\nEach block gets one row. Extra height tracks tokens. ~ marks an unknown or unmatched prefix. All counts are estimates.',
            };
            redraw();
            return;
        }
        const action = {
            v: 'inspect',
            p: 'pin',
            x: 'hide',
            r: 'restore',
            e: 'edit',
            o: 'original',
            c: 'compact',
            u: 'undo',
        }[key];
        if (!action || (!b && key !== 'u')) return;
        if ((archive && !['v', 'u', 'r'].includes(key)) || (!archive && key === 'r')) return;
        const req = { action, id: b?.id, revision: v.revision, archive };
        try {
            if (key === 'v') {
                clear();
                reader = { offset: 0, text: handle(req).text || 'No plain text in this block.' };
                return;
            }
            if (v.busy || stream) throw Error('Wait for Pi to finish');
            if (key !== 'u' && b.locked && !(key === 'p' && b.pinned)) throw Error('Protected block');
            if (['e', 'o'].includes(key) && !b.editable) throw Error('Select editable text');
            if (['x', 'r', 'o'].includes(key) && confirm !== key) {
                clear();
                confirm = key;
                return;
            }
            if (key === 'e' || key === 'c') {
                const data = handle({ ...req, action: 'inspect' });
                editing = true;
                back();
                try {
                    req.value = await ui.editor(
                        key === 'e'
                            ? 'Edit model-visible text'
                            : 'Review summary for ' + data.targets + ' turns',
                        key === 'e' ? data.text : data.draft,
                    );
                } finally {
                    editing = false;
                }
                if (disposed || req.value === undefined || req.value === null) return;
                focus();
                selected = req.id;
            }
            const next = handle(req);
            const change = next.total - v.total;
            v = next;
            if (key === 'r') archive = false;
            clear();
            note =
                {
                    x: 'Hidden',
                    p: b?.pinned ? 'Unpinned' : 'Pinned',
                    u: 'Undone',
                    r: 'Restored',
                    o: 'Original',
                    c: 'Compacted',
                    e: 'Edited',
                }[key] + (change ? '  ' + (change > 0 ? '+' : '') + fmt(change) + ' tokens' : '');
        } catch (e) {
            confirm = undefined;
            note = e.message;
        } finally {
            redraw();
        }
    }
    function render(width) {
        const h = tui.terminal.rows;
        hits.clear();
        if (!v || width < 12 || h < 10) return [truncateToWidth(clean(note || 'Context'), width)];
        const w = width - 3,
            lines = [];
        const fit = (s, n) => {
            const clipped = truncateToWidth(s, n, '…');
            return clipped + ' '.repeat(Math.max(0, n - visibleWidth(clipped)));
        };
        const row = (s = '', key) => {
            if (key) hits.set(lines.length, key);
            lines.push(color('│ ', panel.focused ? accent : 239) + fit(s, w) + ' ');
        };
        const pair = (left, right) => fit(left, Math.max(1, w - visibleWidth(right))) + right;
        const rule = () => row(color('─'.repeat(w), 239));
        const live = stream ? estimate(stream) : 0,
            total = v.total + live;
        const ratio = v.capacity ? total / v.capacity : 0;
        row(
            pair(
                color('▂▄▆ ', accent) + color(archive ? 'ARCHIVE' : 'CONTEXT', white, true),
                color(panel.focused ? 'Esc' : 'F4', accent, true) +
                    color(panel.focused ? ' Back' : ' Manage', muted),
            ),
            'toggle',
        );
        row();
        row(
            pair(
                color('≈' + fmt(total), white, true) +
                    color(
                        (v.capacity ? ' / ' + fmt(v.capacity) : '') +
                            (v.hasImages ? ' text only' : ' tokens'),
                        muted,
                    ),
                color(
                    v.capacity ? Math.round(100 * ratio) + '%' : 'est.',
                    ratio >= 0.9 ? gold : accent,
                    true,
                ),
            ),
        );
        row(meter(v.blocks, v.capacity, w, live));
        row(pair(color('Est. matching prefix', muted), fmt(v.prefix?.tokens)));
        row(
            pair(
                color('Last cache read', muted),
                fmt(v.observed?.model === v.model ? v.observed?.tokens : null),
            ),
        );
        rule();
        const items = list(),
            chosen = current();
        const detail = panel.focused && h >= 17;
        const height = h - lines.length - (detail ? 8 : 2);
        if (reader) {
            const body = wrapTextWithAnsi(
                reader.text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' '),
                w,
            );
            const page = h - lines.length - 2;
            reader.offset = Math.min(reader.offset, Math.max(0, body.length - page));
            for (let i = 0; i < page; i++) row(body[i + reader.offset]);
            rule();
            row(color('↑↓ Scroll    Esc Back', accent), 'esc');
            return lines;
        }
        if (stream && !archive)
            items.unshift({
                id: 'stream',
                type: 'assistant',
                tokens: live,
                title: text(stream),
                locked: true,
            });
        const index = Math.max(0, items.indexOf(chosen));
        const blocks = allocate(items, Math.max(1, height), panel.focused ? index : 0);
        if (!blocks.length) row(color(archive ? 'No archived turns' : 'Waiting for context', muted));
        for (const { b, rows } of blocks) {
            const active = panel.focused && b === chosen;
            const tint = palette[b.type] ?? muted;
            const label = archive ? b.title : b.id === 'stream' ? 'Writing…' : (names[b.type] ?? 'Other');
            const cold = !archive && (!v.prefix || items.length - 1 - items.indexOf(b) >= v.prefix.count);
            const flag = b.pinned ? '◆' : b.edited ? '*' : cold ? '~' : ' ';
            const bar = color('██ ', tint);
            const count = flag + ' ' + fmt(b.tokens);
            const title = clean(label);
            const selectedLine = pair(' › ' + title, count + ' ');
            const highlight = (s) => '\x1b[1;38;5;16;48;5;' + tint + 'm' + s + '\x1b[0m';
            row(
                active ? highlight(selectedLine) : pair(bar + color(title, tint, true), color(count, muted)),
                b,
            );
            const subtitle = clean(b.title ?? '');
            const caption = !archive && subtitle !== title ? color(subtitle, muted) : '';
            for (let i = 1; i < rows; i++) {
                row(bar + (i === 1 ? caption : ''), b);
            }
        }
        while (lines.length < h - (detail ? 8 : 2)) row();
        rule();
        if (detail) {
            row(color(clean(chosen?.title || 'Archive empty'), white, true), 'v');
            row(
                color(
                    v.busy
                        ? 'Running · read only'
                        : archive
                          ? 'Excluded turn'
                          : chosen?.pinned
                            ? 'Pinned original'
                            : chosen?.locked
                              ? 'Protected'
                              : chosen?.editable
                                ? 'Editable text'
                                : 'Historical turn',
                    muted,
                ),
            );
            const actions = !chosen
                ? []
                : archive
                  ? [['r', 'Restore']]
                  : chosen.pinned
                    ? [['p', 'Unpin']]
                    : chosen.locked
                      ? []
                      : [
                            ['p', 'Pin'],
                            ['x', 'Hide'],
                        ];
            const buttons = (entries) => {
                let s = '';
                const targets = [];
                for (const [key, label] of entries) {
                    const start = visibleWidth(s);
                    s += color(key, accent, true) + ' ' + color(label, white) + '  ';
                    targets.push({ start, end: visibleWidth(s), key });
                }
                row(s, targets);
            };
            buttons([['v', 'Read'], ...(v.busy ? [] : actions)]);
            buttons(
                !archive && chosen && !chosen.locked && !v.busy
                    ? [
                          ...(chosen.editable ? [['e', 'Edit']] : []),
                          ['c', 'Compact'],
                          ...(chosen.edited ? [['o', 'Reset']] : []),
                      ]
                    : [],
            );
            buttons([
                ['tab', archive ? 'Active' : 'Archive'],
                ...(v.canUndo ? [['u', 'Undo']] : []),
                ['?', 'Help'],
            ]);
            if (confirm) {
                const group = v.blocks.filter((item) => item.group === chosen?.group);
                const size = group.reduce((n, item) => n + item.tokens, 0);
                const first = v.blocks.indexOf(group[0]);
                const lost = v.prefix
                    ? v.blocks.slice(first, v.prefix.count).reduce((n, item) => n + item.tokens, 0)
                    : null;
                row(
                    color(
                        confirm === 'x'
                            ? 'x Hide −' + fmt(size) + '  prefix −' + fmt(lost)
                            : confirm === 'r'
                              ? 'r Restore turn?'
                              : 'o Reset edit?',
                        gold,
                    ),
                    confirm,
                );
            } else row(color(clean(note || v.warning), gold));
        }
        const hint = !detail && confirm ? confirm + ' again to confirm' : '↑↓ Select   Esc Back';
        row(
            color(panel.focused ? hint : v.busy ? '● Working' : 'Click a block to inspect', muted),
            panel.focused ? 'esc' : 'toggle',
        );
        return lines.slice(0, h);
    }
    const panel = {
        focused: false,
        capturesViewportInput: true,
        render,
        update,
        invalidate() {},
        toggle() {
            if (!editing) panel.focused ? back() : focus();
        },
        dispose() {
            disposed = true;
            clearTimeout(timer);
            if (panel.focused) back();
        },
        handleInput(data) {
            if (matchesKey(data, 'escape') || data === 'q') return void act('esc');
            if (matchesKey(data, 'up') || data === 'k') return move(-1);
            if (matchesKey(data, 'down') || data === 'j') return move(1);
            if (matchesKey(data, 'tab')) return void act('tab');
            if (matchesKey(data, 'enter')) return void act('v');
            if (data.length === 1) void act(data);
        },
        handleMouse(e) {
            if (e.type === 'wheel') {
                focus();
                move(Math.sign(e.wheelDelta));
            }
            if (e.type === 'click' && e.button === 'left') {
                const hit = hits.get(e.y);
                if (hit === 'toggle') panel.toggle();
                else if (hit) {
                    focus();
                    if (Array.isArray(hit)) {
                        const key = hit.find((t) => e.x - 2 >= t.start && e.x - 2 < t.end)?.key;
                        if (key) void act(key);
                    } else if (typeof hit === 'string') void act(hit);
                    else if (hit.id !== 'stream') {
                        selected = hit.id;
                        clear();
                        if (e.clickCount >= 2) void act('v');
                        redraw();
                    }
                }
            }
            return { handled: true };
        },
    };
    refresh();
    return panel;
}
