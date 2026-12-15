import { clean, estimate, text } from './core.mjs';
import { actions, controls, help, shortcut } from './controls.mjs';
import { palette, towerRows } from './tower.mjs';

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
    async function act(input) {
        const key = shortcut(input);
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
                text: help,
            };
            redraw();
            return;
        }
        const action = actions[key];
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
            if (key !== 'u' && b.locked && !(key === 'p' && b.pinned)) throw Error('Locked block');
            if (['e', 'o'].includes(key) && !b.editable) throw Error('Select editable text');
            if (['f', 'r', 'o'].includes(key) && confirm !== key) {
                clear();
                confirm = key;
                return;
            }
            if (key === 'e' || key === 's') {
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
                    f: 'Turn forgotten',
                    p: b?.pinned ? 'Unprotected' : 'Protected',
                    u: 'Undone',
                    r: 'Turn restored',
                    o: 'Original',
                    s: 'Summarized',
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
                color('▂▄▆ ', accent) + color(archive ? 'FORGOTTEN' : 'CONTEXT', white, true),
                color(panel.focused ? 'Esc' : 'F4', accent, true) +
                    color(panel.focused ? ' Back' : ' Manage', muted),
            ),
            'toggle',
        );
        const balance = v.capacity - total;
        const space = !v.capacity
            ? 'Capacity unknown'
            : fmt(Math.abs(balance)) + (balance < 0 ? ' over' : ' available');
        row(
            pair(
                color(space, balance < 0 && v.capacity ? gold : muted),
                color(v.archived.length ? v.archived.length + ' forgotten' : '', muted),
            ),
        );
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
        const blocks = [...items].reverse();
        const chart = towerRows(blocks, v.capacity, height, panel.focused ? chosen : undefined, archive);
        const tint = (block) => (block ? (palette[block.type] ?? muted) : 236);
        for (const [i, cell] of chart.entries()) {
            const { upper, lower, label: b } = cell;
            const stripe = archive
                ? ''
                : !v.capacity
                  ? color('┊   ', muted)
                  : '\x1b[38;5;' + tint(upper) + ';48;5;' + tint(lower) + 'm▀▀▀\x1b[0m ';
            const room = w - (archive ? 0 : 4);
            const target = lower ?? upper;
            let caption = '';
            if (b) {
                const name = archive ? b.title : b.id === 'stream' ? 'Writing…' : (names[b.type] ?? 'Other');
                const flag = b.pinned ? 'P ' : b.edited ? '* ' : '';
                const count = flag + fmt(b.tokens);
                const active = panel.focused && b === chosen;
                const title = fit((active ? '› ' : '  ') + clean(name), Math.max(1, room - count.length - 1));
                caption = active
                    ? '\x1b[7m' + title + count + ' \x1b[0m'
                    : color(title, archive ? muted : tint(b), true) + color(count, muted);
            } else if (!items.length && i === 0)
                caption = color(archive ? 'No forgotten turns' : 'Waiting for context', muted);
            else if (i === 0 && !target && !archive && v.capacity && total < v.capacity)
                caption = color('  Available', muted);
            else if (target && chart[i - 1]?.label === target)
                caption = color('  ' + clean(target.title ?? ''), muted);
            row(stripe + caption, { block: b ?? target, bar: target });
        }
        rule();
        if (detail) {
            const group = chosen?.group ? v.blocks.filter((item) => item.group === chosen.group) : [];
            const size = group.reduce((n, item) => n + item.tokens, 0);
            row(
                color(clean(chosen?.title || (archive ? 'No forgotten turns' : 'No blocks')), white, true),
                'v',
            );
            row(
                color(
                    v.busy
                        ? 'Running · read only'
                        : archive
                          ? 'Forgotten turn'
                          : chosen?.pinned
                            ? 'Protected original'
                            : chosen?.locked
                              ? 'Locked'
                              : chosen
                                ? 'Turn · ' +
                                  group.length +
                                  (group.length === 1 ? ' msg · ' : ' msgs · ') +
                                  fmt(size) +
                                  ' tokens'
                                : '',
                    muted,
                ),
            );
            const buttons = (entries) => {
                let s = '';
                const targets = [];
                for (const [key, label] of entries) {
                    if (s) s += '  ';
                    const start = visibleWidth(s);
                    s += color(key, accent, true) + ' ' + color(label, white);
                    targets.push({ start, end: visibleWidth(s), key });
                }
                row(s, targets);
            };
            const editable = chosen && !v.busy && !archive && !chosen.locked;
            const primary = chosen ? [controls('v')] : [];
            if (chosen && !v.busy) {
                if (archive) primary.push(controls('r'));
                else if (editable || chosen.pinned) primary.push(controls('p', chosen));
            }
            buttons(primary);
            buttons(
                editable ? [controls('f'), ...(chosen.editable ? [controls('e')] : []), controls('s')] : [],
            );
            if (!confirm)
                buttons([
                    ['Tab', archive ? 'Active' : 'Forgotten'],
                    ...(v.canUndo && !v.busy ? [controls('u')] : []),
                ]);
            if (confirm) {
                const first = v.blocks.indexOf(group[0]);
                const lost = v.prefix
                    ? v.blocks.slice(first, v.prefix.count).reduce((n, item) => n + item.tokens, 0)
                    : null;
                row(color(confirm === 'f' ? 'Est. prefix loss ' + fmt(lost) : 'Review change', muted));
                row(
                    color(
                        confirm === 'f'
                            ? 'Forget turn · −' + fmt(size) + ' tokens'
                            : confirm === 'r'
                              ? 'r Restore turn?'
                              : 'o Restore original?',
                        gold,
                    ),
                    confirm,
                );
            } else
                row(
                    color(clean(note || v.warning || (chosen?.edited ? 'o Restore original' : '')), gold),
                    chosen?.edited && !note && !v.warning ? 'o' : undefined,
                );
        }
        const hint = confirm ? confirm + ' again · Esc Cancel' : '↑↓ Select   ? Help';
        row(
            color(panel.focused ? hint : v.busy ? '● Working' : 'Click a block to select', muted),
            panel.focused ? (confirm ? 'esc' : '?') : 'toggle',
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
                    else {
                        const block = e.x < 5 && !archive ? (hit.bar ?? hit.block) : hit.block;
                        if (!block || block.id === 'stream') return { handled: true };
                        selected = block.id;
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
