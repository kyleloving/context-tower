#!/usr/bin/env node
import { request } from '../src/bridge.mjs';
import { tower, prefix, mutate, inspect } from '../src/tower.mjs';
import { render, fmt } from '../src/terminal.mjs';
import { empty } from '../src/core.mjs';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const demo = process.argv[2] === '--demo',
    socket = process.argv[2];
if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Tower requires a terminal.');
    process.exit(1);
}
const msg = (role, content, timestamp, extra = {}) => ({ role, content, timestamp, ...extra });
const raw = demo
    ? [
          msg('user', 'Implement the context compiler. Keep the original conversation intact.', 1),
          msg(
              'assistant',
              [{ type: 'toolCall', id: 'r', name: 'read', arguments: { path: 'src/core.mjs' } }],
              2,
          ),
          msg(
              'toolResult',
              [{ type: 'text', text: readFileSync(new URL('../src/core.mjs', import.meta.url), 'utf8') }],
              3,
              { toolCallId: 'r', toolName: 'read' },
          ),
          msg('assistant', 'The compiler now preserves tool pairs and protects the latest turn.', 4),
          msg('user', 'Run the tests and inspect failures.', 5),
          msg(
              'assistant',
              [{ type: 'toolCall', id: 's', name: 'read', arguments: { path: 'testing/SKILL.md' } }],
              6,
          ),
          msg(
              'toolResult',
              [
                  {
                      type: 'text',
                      text: 'Testing guide\n\n1. Run the suite locally.\n2. Verify that hiding a turn preserves tool pairs.\n3. Check that undo restores the original projection.',
                  },
              ],
              7,
              { toolCallId: 's', toolName: 'read' },
          ),
          msg(
              'assistant',
              [{ type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'npm test' } }],
              8,
          ),
          msg(
              'toolResult',
              [
                  {
                      type: 'text',
                      text: 'PASS  Identity projection\nPASS  Tool pairs\nPASS  Latest turn protected\nPASS  Restore hidden turns\nPASS  Undo compaction\nPASS  Prefix comparison\n\n6 passed, 0 failed',
                  },
              ],
              9,
              { toolCallId: 'b', toolName: 'bash' },
          ),
          msg('assistant', 'All six checks passed. The original messages are unchanged.', 10),
          msg('user', 'Review the implementation.', 11),
      ]
    : [];
const meta = {
    system: 'You are a coding agent. Preserve the original session history.',
    tools: [
        { name: 'read', description: 'Read a file.' },
        { name: 'bash', description: 'Execute a command.' },
    ],
    model: 'demo',
    capacity: 3000,
};
let state = empty(),
    base = tower(raw, state, meta),
    rev = 0,
    demoUndo = [];
async function rpc(req) {
    if (!demo) return request(socket, req);
    if (req.action === 'inspect') {
        if (
            tower(raw, state, meta).blocks.some((b) => b.id === req.id && b.type === 'summary' && !b.group) &&
            state.compact
        )
            return { text: state.compact.summary, targets: 0 };
        if (req.id === 'system' || req.id === 'tools')
            return {
                text: req.id === 'system' ? meta.system : JSON.stringify(meta.tools, null, 2),
                targets: 0,
            };
        return inspect(raw, state, req.id, req.archive === true);
    }
    if (req.action !== 'view') {
        if (req.revision !== String(rev)) throw Error('Context changed');
        if (req.action === 'undo') {
            if (!demoUndo.length) throw Error('Nothing to undo');
            state = demoUndo.pop();
        } else if (req.action === 'send') {
            base = tower(raw, state, meta);
        } else {
            const next = mutate(raw, state, req);
            demoUndo.push(state);
            state = next;
        }
        rev++;
    }
    const v = tower(raw, state, meta);
    return {
        ...v,
        revision: String(rev),
        sessionId: 'demo',
        prefix: prefix(v, base),
        observed: null,
        busy: false,
        canUndo: demoUndo.length > 0,
        compacted: !!state.compact,
        warning: '',
    };
}
const esc = '\x1b[',
    reset = esc + '0m';
const mouse = (on) => ['?1000', '?1006'].map((mode) => esc + mode + (on ? 'h' : 'l')).join('');
let reader = null,
    hits = new Map(),
    lastFrame = '',
    preview = '',
    previewKey = '';
let v = null,
    sel = null,
    archive = false,
    notice = 'Connecting to Pi...',
    running = false,
    quit = false,
    seen = false,
    lostSince = 0,
    confirm = null;
function list() {
    return archive ? (v?.archived ?? []) : [...(v?.blocks ?? [])].reverse();
}
function pick() {
    const a = list();
    return a.find((x) => x.id === sel) ?? a[0];
}
function select(delta) {
    const a = list();
    if (!a.length) return;
    let i = a.findIndex((b) => b.id === sel);
    sel = a[Math.max(0, Math.min(a.length - 1, (i < 0 ? 0 : i) + delta))].id;
    confirm = null;
    notice = '';
    draw();
}
function draw() {
    if (quit) return;
    const b = pick();
    sel = b?.id ?? null;
    const w = process.stdout.columns || 28,
        h = process.stdout.rows || 30;
    const key = [v?.revision, archive, sel, w >= 72].join('/');
    if (key !== previewKey) {
        previewKey = key;
        preview = '';
        if (b && w >= 72) {
            rpc({ action: 'inspect', id: b.id, archive, revision: v.revision })
                .then((data) => {
                    if (key === previewKey) {
                        preview = data.text?.slice(0, 1500);
                        draw();
                    }
                })
                .catch(() => {});
        }
    }
    const result = render({ v, w, h, demo, archive, sel, notice, confirm, reader, preview });
    hits = result.hits;
    if (lastFrame !== result.frame) process.stdout.write(result.frame);
    lastFrame = result.frame;
}
async function refresh() {
    if (running || quit || reader || (demo && seen)) return;
    running = true;
    try {
        const newV = await rpc({ action: 'view' });
        if (v && newV.sessionId !== v.sessionId) {
            sel = null;
            confirm = null;
        }
        if (v && v.revision !== newV.revision && confirm) confirm = null;
        v = newV;
        if (!seen || lostSince) {
            notice = demo ? 'Try j then x twice' : '';
        }
        seen = true;
        lostSince = 0;
        draw();
    } catch (e) {
        notice = seen ? 'Disconnected / reconnecting' : 'Waiting for Pi...';
        if (!lostSince) lostSince = Date.now();
        v = null;
        draw();
        if (Date.now() - lostSince > (seen ? 12000 : 30000)) exit();
    } finally {
        running = false;
    }
}
function editor(content) {
    const dir = mkdtempSync(join(tmpdir(), 'tower-edit-'));
    const file = join(dir, 'context.txt');
    try {
        writeFileSync(file, content, { mode: 0o600 });
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write(mouse(false) + esc + '?1049l' + esc + '?25h');
        const editor =
            process.env.PI_TOWER_EDITOR ||
            process.env.VISUAL ||
            process.env.EDITOR ||
            (process.platform === 'win32' ? 'notepad.exe' : 'vi');
        const r = spawnSync(editor, [file], { stdio: 'inherit' });
        if (r.error) throw r.error;
        if (r.status !== 0) return undefined;
        return readFileSync(file, 'utf8');
    } finally {
        rmSync(dir, { recursive: true, force: true });
        lastFrame = '';
        process.stdout.write(mouse(true) + esc + '?1049h' + esc + '?25l' + esc + '2J');
        process.stdin.setRawMode(true);
        process.stdin.resume();
    }
}
async function action(a) {
    if (!v || running) return;
    const b = pick();
    if (!b && !['undo', 'send'].includes(a)) return;
    if (v.busy && a !== 'inspect') {
        notice = 'Wait until Pi is idle';
        draw();
        return;
    }
    if (a === 'edit' && !b.editable) {
        notice = 'This block is not editable';
        draw();
        return;
    }
    if (['hide', 'compact'].includes(a) && b.locked) {
        notice = 'This block is protected';
        draw();
        return;
    }
    if (a === 'compact' && !b.group) {
        notice = 'Select a historical turn';
        draw();
        return;
    }
    running = true;
    try {
        let req = { action: a, id: b?.id, revision: v.revision, archive };
        if (['edit', 'compact', 'inspect'].includes(a)) {
            const data = await rpc({ ...req, action: 'inspect' });
            if (a === 'inspect') {
                reader = { title: b.title, text: data.text || '(No text content)', offset: 0 };
                return;
            }
            if (a === 'compact' && !data.targets) throw Error('No eligible turns before boundary');
            const value = editor(a === 'compact' ? data.draft : data.text);
            if (value === undefined) return;
            req.value = value;
        }
        const position = list().findIndex((item) => item.id === sel);
        v = await rpc(req);
        if (a === 'hide') sel = list()[Math.min(position, list().length - 1)]?.id;
        if (a === 'restore') archive = false;
        notice =
            {
                hide: 'Turn excluded',
                pin: 'Pin toggled',
                compact: 'Compaction applied',
                edit: 'Text replaced',
                restore: 'Turn restored',
                undo: 'Previous settings restored',
                original: 'Original text restored',
                send: 'Demo cache baseline updated',
            }[a] ?? 'Applied';
    } catch (e) {
        notice = e.message;
    } finally {
        running = false;
        confirm = null;
        draw();
    }
}
function exit() {
    if (quit) return;
    quit = true;
    clearInterval(interval);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write(mouse(false) + reset + esc + '?25h' + esc + '?1049l');
    process.exit(0);
}
process.stdout.write(mouse(true) + esc + '?1049h' + esc + '?25l' + esc + '2J');
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.setEncoding('utf8');
const help = [
    'NAVIGATION',
    'Up / Down or k / j   Move',
    'Click a row to select',
    'v   Read full text',
    'Tab   Archive / active',
    'Esc   Back or cancel',
    'q   Quit',
    '',
    'TURN ACTIONS',
    'x twice   Hide entire turn',
    'r twice   Restore from archive',
    'p   Pin / unpin original',
    'e   Edit plain text',
    'o   Restore original text',
    'c   Compact through turn',
    'u   Undo last change',
    '',
    'READING THE TOWER',
    'Newest blocks are first. The column on the left shows their size against capacity.',
    'P   Pinned',
    '*   Edited',
    '~   Outside matching prefix or unknown baseline',
    'Counts are token estimates. The latest turn is protected.',
    demo
        ? 'Enter simulates a request using the current context. All data is synthetic.'
        : 'Ctrl-b then Left returns to Pi.',
].join('\n');
function input(s) {
    if (s === '\x03') return exit();
    const click = /^\x1b\[<(\d+);(\d+);(\d+)([mM])$/.exec(s);
    if (click) {
        if (click[4] === 'm') return;
        if (click[1] === '64') s = 'k';
        else if (click[1] === '65') s = 'j';
        else {
            if (!reader && !running && click[1] === '0' && hits.has(+click[3])) {
                sel = hits.get(+click[3]);
                confirm = null;
                notice = '';
                draw();
            }
            return;
        }
    }
    if (reader) {
        const page = Math.max(1, (process.stdout.rows || 30) - 4);
        if (['q', '\x1b', '?', 'v'].includes(s)) reader = null;
        else
            reader.offset +=
                { k: -1, j: 1, '\x1b[A': -1, '\x1b[B': 1, '\x1b[5~': -page, '\x1b[6~': page }[s] || 0;
        draw();
        return;
    }
    if (s === '?' && !running) {
        confirm = null;
        reader = { title: 'Shortcuts', text: help, offset: 0 };
        draw();
        return;
    }
    if (s === 'q') {
        exit();
        return;
    }
    if (running) return;
    if (s === '\x1b[A' || s === 'k') {
        select(-1);
        return;
    }
    if (s === '\x1b[B' || s === 'j') {
        select(1);
        return;
    }
    if (s === '\t') {
        archive = !archive;
        sel = null;
        confirm = null;
        notice = '';
        draw();
        return;
    }
    if (s === '\x1b') {
        confirm = null;
        notice = '';
        draw();
        return;
    }
    if (s === '\r' && demo) {
        action('send');
        return;
    }
    const a = {
        x: 'hide',
        p: 'pin',
        e: 'edit',
        c: 'compact',
        v: 'inspect',
        r: 'restore',
        u: 'undo',
        o: 'original',
    }[s];
    if (!a) return;
    if (archive && !['restore', 'inspect', 'undo'].includes(a)) {
        notice = 'Restore archived turn first';
        draw();
        return;
    }
    if (!archive && a === 'restore') {
        notice = 'Tab opens archived turns';
        draw();
        return;
    }
    if (['hide', 'restore'].includes(a)) {
        const b = pick();
        if (!confirm || confirm.action !== a || confirm.id !== b?.id) {
            if (!b) return;
            if (a === 'restore') notice = 'Restore turn';
            if (a === 'hide') {
                if (b.locked) {
                    notice = 'This block is protected';
                    draw();
                    return;
                }
                const at = v.blocks.findIndex((x) => x.group === b.group);
                const group = v.blocks.filter((x) => x.group === b.group).reduce((n, x) => n + x.tokens, 0);
                const start = v.blocks.slice(0, at).reduce((n, x) => n + x.tokens, 0);
                const lost = v.prefix == null ? null : Math.max(0, v.prefix.tokens - start);
                notice = `Free ${fmt(group)} / prefix loss ${fmt(lost)}`;
            }
            confirm = { action: a, id: b.id };
            draw();
            return;
        }
    }
    action(a);
}
process.stdin.on('data', (chunk) => {
    if (chunk.startsWith('\x1b[<')) {
        for (const event of chunk.match(/\x1b\[<[0-9;]+[mM]/g) ?? []) input(event);
    } else input(chunk);
});
process.stdout.on('resize', () => {
    lastFrame = '';
    draw();
});
process.on('SIGTERM', exit);
process.on('SIGHUP', exit);
const interval = setInterval(refresh, 500);
draw();
refresh();
