import { raster, palette } from './tower.mjs';

const ink = 255,
    muted = 110,
    mint = 121,
    gold = 222,
    dim = 60,
    navy = 234,
    panel = 235;
const labels = {
    system: 'System',
    tools: 'Tools',
    query: 'You',
    assistant: 'Assistant',
    skill: 'Skill',
    result: 'Result',
    call: 'Tool call',
    summary: 'Summary',
};
const plain = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');
const fit = (s, n) => {
    s = plain(s);
    if (n <= 0) return '';
    return s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n);
};
const paint = (s, fg = ink, bg = navy, bold = false) =>
    `\x1b[0;${bold ? '1;' : ''}38;5;${fg};48;5;${bg}m${s}`;
export const fmt = (n) =>
    n == null ? '?' : n < 1000 ? String(n) : (n / 1000).toFixed(n % 1000 ? 1 : 0) + 'k';

function wrap(text, width) {
    const lines = [];
    for (let line of text.split(/\r?\n/)) {
        line = plain(line.replaceAll('\t', '    '));
        while (line.length > width) {
            const space = line.lastIndexOf(' ', width);
            const at = space > width / 2 ? space : width;
            lines.push(line.slice(0, at));
            line = line.slice(at).trimStart();
        }
        lines.push(line);
    }
    return lines;
}

export function render({ v, w, h, demo, archive, sel, notice, confirm, reader, preview }) {
    const lines = [],
        hits = new Map();
    const row = (s, color = ink, bg = navy, bold = false) =>
        lines.push(paint(fit(' ' + s, w), color, bg, bold));
    const pair = (left, right, color = ink, bg = navy) => {
        const n = Math.min(w, right.length + 2);
        lines.push(paint(fit(' ' + left, w - n), color, bg, true) + paint(fit(' ' + right, n), color, bg));
    };
    function finish() {
        while (lines.length < h) row('');
        return { hits, frame: '\x1b[H' + lines.slice(0, h).join('\r\n') + '\x1b[0m' };
    }
    if (w < 16 || h < 10) {
        row('Resize to 16x10', gold);
        row('q quit');
        return finish();
    }
    pair(
        w < 23 ? 'TOWER' : 'CONTEXT TOWER',
        demo ? 'DEMO' : v?.busy ? 'BUSY' : v ? 'LIVE' : 'WAIT',
        mint,
        23,
    );
    if (reader) {
        const body = wrap(reader.text, w - 2),
            page = h - 4;
        reader.offset = Math.min(Math.max(0, reader.offset), Math.max(0, body.length - page));
        pair(reader.title, reader.offset + 1 + '/' + body.length, gold, panel);
        for (let i = 0; i < page; i++) row(body[reader.offset + i] ?? '');
        row('Up/Down scroll   PgUp/PgDn page', muted);
        row('Esc back', mint, panel);
        return finish();
    }
    if (!v) {
        row(notice, gold);
        row('q quit', muted);
        return finish();
    }

    const items = archive ? v.archived : [...v.blocks].reverse();
    const index = Math.max(
            0,
            items.findIndex((b) => b.id === sel),
        ),
        b = items[index];
    const wide = w >= 72,
        short = h < 17,
        narrow = w < 32;
    const p = v.prefix?.tokens,
        cache = v.observed?.model === v.model ? v.observed.tokens : null;
    const ratio = v.capacity ? v.total / v.capacity : null;
    const used = fmt(v.total) + '/' + fmt(v.capacity || null);
    pair(
        (narrow ? '' : 'Context   ') + used,
        ratio == null ? 'est' : Math.round(100 * ratio) + '%',
        ratio > 0.9 ? gold : ink,
    );
    const fill = Math.round((w - 2) * Math.min(1, ratio ?? 0));
    lines.push(
        paint(' ') +
            paint('━'.repeat(fill), ratio > 0.9 ? gold : mint) +
            paint('━'.repeat(w - 2 - fill) + ' ', dim),
    );
    if (!short) {
        const metrics =
            'Prefix ' + fmt(p) + (w >= 32 ? '   Cold ' + fmt(p == null ? null : v.total - p) : '');
        if (w >= 48) pair(metrics, 'Last cache read ' + fmt(cache), muted);
        else row(metrics, muted);
    }
    const left = wide ? Math.min(60, Math.floor(w * 0.54)) : w;
    const right = w - left;
    const title = archive ? 'Archive' : 'Active';
    const count = b ? index + 1 + '/' + items.length : '0';
    const head = title + ' ' + count;
    lines.push(
        paint(fit(' ' + head, left - 5) + '  est', muted, panel) +
            (wide ? paint(fit('  SELECTED ' + (archive ? 'TURN' : 'BLOCK'), right), muted, panel) : ''),
    );
    const rows = h - lines.length - (short ? 2 : 4) - (!wide && !short ? 2 : 0);
    const start = Math.max(0, Math.min(index - Math.floor(rows / 2), items.length - rows));
    const bar = archive ? 0 : left >= 36 ? 4 : left >= 22 ? 2 : 0;
    const cells = raster(v.blocks, v.capacity, rows);
    const status = !b
        ? ''
        : archive
          ? 'Excluded turn'
          : b.pinned
            ? 'Pinned'
            : b.locked
              ? 'Protected'
              : b.editable
                ? 'Editable'
                : 'View only';
    const type = archive ? 'Turn' : (labels[b?.type] ?? 'Other');
    const detail = [];
    if (wide && b) {
        const field = (s, c = ink, bold = false) => detail.push(paint(fit('  ' + s, right), c, panel, bold));
        field('');
        field(type + '   /   ' + b.tokens.toLocaleString('en-US') + ' tokens', mint, true);
        field(status + (b.edited ? '   /   Edited' : ''), gold);
        field('');
        const excerpt = wrap((preview || b.title || type).slice(0, 1500), right - 4);
        for (const line of excerpt.slice(0, Math.max(1, rows - 6))) field(line);
        field('');
        field('v  Read full text', muted);
    }
    for (let i = 0; i < rows; i++) {
        const item = items[start + i],
            selected = !!item && i + start === index;
        const bg = selected ? 24 : navy;
        let line = '';
        if (bar) {
            const [top, bottom] = cells[i];
            const color = (j) => (j < 0 ? 237 : (palette[v.blocks[j].type] ?? muted));
            line = paint(' ') + paint('▀'.repeat(bar - 1), color(top), color(bottom));
        }
        const space = left - bar;
        if (item) {
            hits.set(lines.length + 1, item.id);
            const name = archive ? item.title : (labels[item.type] ?? 'Other');
            const flag = item.pinned
                ? 'P'
                : item.edited
                  ? '*'
                  : !archive && (!v.prefix || items.length - 1 - start - i >= v.prefix.count)
                    ? '~'
                    : ' ';
            const color = selected ? ink : (palette[item.type] ?? muted);
            const label = !archive && space >= 32 ? name.padEnd(10) + ' ' + item.title : name;
            line += paint(selected ? ' >' : '  ', mint, bg, true) + paint(flag + ' ', gold, bg);
            line +=
                paint(fit(label, space - 11), color, bg, selected) +
                paint(fit(fmt(item.tokens).padStart(6), 6) + ' ', selected ? ink : muted, bg);
        } else {
            line += paint(
                fit(!items.length && i === 0 ? (archive ? ' Archive empty' : ' No blocks') : '', space),
                muted,
            );
        }
        lines.push(line + (wide ? (detail[i] ?? paint(' '.repeat(right), ink, panel)) : ''));
    }
    if (!wide && !short) {
        row(b?.title || (archive ? 'Tab to return' : ''), ink, panel, true);
        row(status, gold, panel);
    }
    const keys = !b
        ? 'Tab switch'
        : v.busy
          ? 'v Read  /  Busy'
          : archive
            ? 'r Restore  v Read'
            : b.pinned
              ? 'p Unpin  v Read'
              : b.locked
                ? 'v Read  /  Locked'
                : 'x Hide  p Pin' + (b.editable ? '  e Edit' : '') + '  c Compact  v Read';
    if (!short) {
        row(keys + (v.canUndo ? '  u Undo' : ''), mint);
        row(
            narrow
                ? 'Tab ' + (archive ? 'active' : 'archive')
                : 'Up/Down move   Tab ' +
                      (archive ? 'active' : 'archive') +
                      ' (' +
                      v.archived.length +
                      ')' +
                      (demo ? '   Enter simulate request' : ''),
            muted,
        );
    }
    const hint = confirm
        ? (confirm.action === 'hide' ? 'x Hide' : 'r Restore') + ' again' + (w >= 32 ? '  /  ' + notice : '')
        : notice || v.warning || (short ? keys : '');
    row(hint, confirm ? navy : gold, confirm ? gold : navy, !!confirm);
    row(
        w < 30
            ? '? Help  q Quit'
            : '? All keys    q Quit' + (w >= 55 ? '      ~ Outside matching prefix' : ''),
        muted,
        panel,
    );
    return finish();
}
