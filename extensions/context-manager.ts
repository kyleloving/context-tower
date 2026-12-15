import { actions, shortcut, help } from '../src/controls.mjs';
import { readFileSync, statSync } from 'node:fs';
import {
    empty,
    copy,
    text,
    estimate,
    key,
    clean,
    groups,
    hidden,
    compile,
    eligible,
    editable,
    skillOptions,
} from '../src/core.mjs';
import { tower, prefix, mutate, inspect } from '../src/tower.mjs';
import { changes, entryType, replay, reconcile } from '../src/session.mjs';
import type {
    ExtensionAPI,
    ExtensionContext,
    ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';

type Skill = { name: string; filePath?: string; path?: string };
function registeredSkills(ctx: ExtensionContext): Skill[] {
    if ('getSystemPromptOptions' in ctx && typeof ctx.getSystemPromptOptions === 'function')
        return ctx.getSystemPromptOptions()?.skills ?? [];
    return [];
}
type Projection = {
    version: number;
    hidden: string[];
    pinned: string[];
    edits: Record<string, string>;
    compact: { ids: string[]; boundary: string; summary: string } | null;
    skills: Record<string, string>;
    tools: string[] | null;
};
type Snapshot = { name: string; state: Projection };
type Request = { action: string; revision?: string; id?: string; archive?: boolean; value?: string };
type Panel = { update(event: string, message?: unknown): void; dispose(): void };
type Attach = (context: ExtensionContext, handle: (req: Request) => unknown) => Panel | undefined;
import { createHash } from 'node:crypto';

export default function (pi: ExtensionAPI) {
    installManager(pi);
}

export function installManager(pi: ExtensionAPI, attach?: Attach) {
    let state: Projection = empty(),
        persisted: Projection = empty(),
        snapshots: Snapshot[] = [],
        catalog: Skill[] = [],
        sessionId = '',
        warning = '',
        toolBaseline: string[] | null = null;
    let baseline: ReturnType<typeof tower> | null = null,
        pending: ReturnType<typeof tower> | null = null,
        observed: { tokens: number; model: string; input: number | null } | null = null,
        busy = false,
        activeContext: ExtensionContext | null = null;
    const undo: Projection[] = [];
    function restore(ctx: ExtensionContext) {
        baseline = null;
        pending = null;
        observed = null;
        undo.length = 0;
        busy = false;
        sessionId = ctx.sessionManager.getSessionId();
        state = empty();
        snapshots = [];
        warning = '';
        if (toolBaseline !== null) pi.setActiveTools(toolBaseline);
        toolBaseline = null;
        const restored = replay(ctx.sessionManager.getBranch());
        persisted = restored.state;
        snapshots = restored.snapshots;
        state = reconcile(persisted, source(ctx));
        if (state.pinned.length !== persisted.pinned.length)
            warning = 'Protected turns missing from this branch.';
        catalog = registeredSkills(ctx);
    }
    function sync(ctx: ExtensionContext) {
        if (sessionId !== ctx.sessionManager.getSessionId()) restore(ctx);
    }
    function save(ctx: ExtensionContext, snapshotName?: string) {
        try {
            pi.appendEntry(entryType, changes(persisted, state, snapshotName));
        } catch (error) {
            state = copy(persisted);
            throw error;
        }
        if (snapshotName) snapshots.push({ name: snapshotName, state: copy(persisted) });
        persisted = copy(state);
        status(ctx);
        panel?.update('settings');
    }
    function status(ctx: ExtensionContext) {
        if (!attach)
            ctx.ui.setStatus?.(
                'context-tower',
                `Context Tower ${state.hidden.length} forgotten · ${state.pinned.length} protected${state.compact ? ' · summarized' : ''}`,
            );
    }
    function source(ctx: ExtensionContext) {
        return ctx.sessionManager.buildSessionProjection().messages;
    }
    function modelKey(ctx: ExtensionContext) {
        return `${ctx.model?.provider ?? 'unknown'}/${ctx.model?.id ?? 'unknown'}`;
    }
    function metadata(ctx: ExtensionContext) {
        let system: string | undefined, tools: unknown[] | undefined;
        try {
            system = ctx.getSystemPrompt?.();
            const active = new Set(pi.getActiveTools());
            tools = pi
                .getAllTools()
                .filter((t) => active.has(t.name))
                .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
        } catch {}
        return { system, tools, model: modelKey(ctx), capacity: ctx.model?.contextWindow ?? 0 };
    }
    function view(ctx: ExtensionContext) {
        const raw = source(ctx),
            v = tower(raw, state, metadata(ctx));
        const revision = createHash('sha256')
            .update(JSON.stringify([sessionId, state, v.blocks.map((b: any) => b.fingerprint), v.model]))
            .digest('hex');
        const match = prefix(v, baseline);
        return {
            ...v,
            revision,
            sessionId,
            busy: busy || !ctx.isIdle(),
            prefix: match,
            observed,
            warning,
            canUndo: undo.length > 0,
            compacted: !!state.compact,
        };
    }
    function handle(req: Request) {
        const ctx = activeContext;
        if (!ctx) throw Error('Pi session is not ready');
        sync(ctx);
        if (req.action === 'view') return view(ctx);
        if (req.action === 'inspect') {
            const v = view(ctx);
            if (req.revision !== v.revision) throw Error('Context changed; select again');
            const raw = source(ctx);
            const meta = metadata(ctx);
            if (req.id === 'system' || req.id === 'tools')
                return {
                    text: req.id === 'system' ? meta.system : JSON.stringify(meta.tools, null, 2),
                    targets: 0,
                };
            const block = v.blocks.find((b: any) => b.id === req.id);
            if (block?.type === 'summary' && !block.group && state.compact)
                return { text: state.compact.summary, targets: 0 };
            return inspect(raw, state, req.id, req.archive === true);
        }
        apply(ctx, req);
        return view(ctx);
    }
    function apply(ctx: ExtensionContext, req: Request) {
        if (busy || !ctx.isIdle()) throw Error('Pi is running; edits are allowed only while idle');
        if (req.revision !== view(ctx).revision) throw Error('Context changed; select again');
        const before = state;
        if (req.action === 'undo' && !undo.length) throw Error('Nothing to undo');
        const next = req.action === 'undo' ? undo.at(-1)! : mutate(source(ctx), state, req);
        state = next;
        try {
            save(ctx);
        } catch (e) {
            state = before;
            throw e;
        }
        if (req.action === 'undo') undo.pop();
        else {
            undo.push(copy(before));
            if (undo.length > 50) undo.shift();
        }
    }
    let panel: Panel | undefined;
    pi.on('session_start', (_, ctx) => {
        restore(ctx);
        status(ctx);
        activeContext = ctx;
        if (attach && ctx.hasUI) panel = attach(ctx, handle);
    });
    function update(ctx: ExtensionContext, event: string, message?: unknown) {
        activeContext = ctx;
        panel?.update(event, message);
    }
    pi.on('message_start', (event, ctx) => update(ctx, 'message_start', event.message));
    pi.on('message_update', (event, ctx) => update(ctx, 'message_update', event.message));
    pi.on('tool_execution_end', (_, ctx) => update(ctx, 'tool_execution_end'));
    pi.on('session_shutdown', () => {
        panel?.dispose();
        panel = undefined;
        activeContext = null;
    });
    pi.on('agent_start', (_, ctx) => {
        busy = true;
        update(ctx, 'agent_start');
    });
    pi.on('agent_end', (_, ctx) => {
        busy = false;
        update(ctx, 'agent_end');
    });
    pi.on('model_select', (_, ctx) => {
        update(ctx, 'model_select');
    });
    pi.on('before_provider_request', (_, ctx) => {
        if (pending && pending.model === modelKey(ctx)) baseline = pending;
        update(ctx, 'before_provider_request');
    });
    pi.on('message_end', (event, ctx) => {
        update(ctx, 'message_end', event.message);
        const m = event.message;
        if (m?.role === 'assistant' && m.usage && Number.isFinite(m.usage.cacheRead))
            observed = { tokens: m.usage.cacheRead, model: modelKey(ctx), input: m.usage.input ?? null };
    });
    pi.on('session_tree', (_, ctx) => {
        restore(ctx);
        status(ctx);
        update(ctx, 'session_tree');
    });
    pi.on('context', (event, ctx) => {
        sync(ctx);
        const messages = compile(event.messages, state);
        pending = tower(event.messages, state, metadata(ctx));
        if (
            messages.length === event.messages.length &&
            messages.every((m: any, i: number) => m === event.messages[i])
        )
            return;
        return { messages };
    });
    pi.on('before_agent_start', (event, ctx) => {
        sync(ctx);
        const o = event.systemPromptOptions;
        if (Array.isArray(o?.skills))
            catalog = Array.from(
                new Map(
                    [...catalog, ...o.skills].map((s: any) => [s.filePath ?? s.path ?? s.name, s]),
                ).values(),
            );
        if (Object.keys(state.skills).length) {
            try {
                if (
                    !skillOptions(o, state, (p: string) => {
                        if (statSync(p).size > 256 * 1024) throw Error('Skill exceeds 256 KiB');
                        return readFileSync(p, 'utf8');
                    })
                )
                    ctx.ui.notify('Context Tower: structured skill API unavailable; upgrade Pi.', 'warning');
            } catch (e: any) {
                ctx.ui.notify('Context Tower skill load failed: ' + e.message, 'warning');
            }
        }
        if (state.tools === null && toolBaseline !== null) {
            pi.setActiveTools(toolBaseline);
            toolBaseline = null;
        }
        if (state.tools !== null) {
            if (toolBaseline === null) toolBaseline = pi.getActiveTools().slice();
            const known = new Set(pi.getAllTools().map((t) => t.name));
            pi.setActiveTools(state.tools.filter((n: string) => known.has(n)));
        }
    });
    pi.on('session_compact', (_, ctx) => {
        const previousPins = state.pinned.length;
        state = reconcile(state, source(ctx));
        undo.length = 0;
        const missing = previousPins - state.pinned.length;
        warning = missing
            ? 'Pi compaction removed ' + missing + ' protected turn(s).'
            : 'Pi compacted the session. Undo history cleared.';
        ctx.ui.notify(warning, 'warning');
        update(ctx, 'session_compact');
    });
    async function skillMenu(ctx: ExtensionContext) {
        while (true) {
            const available = catalog.length ? catalog : registeredSkills(ctx);
            if (!available.length) {
                ctx.ui.notify(
                    'No skills found, or this Pi version lacks structured skill options.',
                    'warning',
                );
                return;
            }
            const labels = available.map(
                (s: any, i: number) =>
                    `${i + 1}. [${state.skills[s.filePath ?? s.path ?? s.name] ?? 'discoverable'}] ${s.name}`,
            );
            const choice = await ctx.ui.select(
                'Skill registry — prompt visibility, not filesystem access',
                labels,
            );
            if (!choice) return;
            const s = available[labels.indexOf(choice)],
                id = s.filePath ?? s.path ?? s.name;
            const mode = await ctx.ui.select(s.name, ['discoverable', 'loaded', 'off']);
            if (!mode) continue;
            if (mode === 'loaded' && !(s.filePath ?? s.path)) {
                ctx.ui.notify('Skill path unavailable.', 'warning');
                continue;
            }
            state.skills[id] = mode;
            undo.length = 0;
            save(ctx);
        }
    }
    async function toolMenu(ctx: ExtensionContext) {
        while (true) {
            const all = pi.getAllTools(),
                active = state.tools ?? pi.getActiveTools();
            const labels = all.map(
                (t: any, i: number) => `${i + 1}. [${active.includes(t.name) ? 'on' : 'off'}] ${t.name}`,
            );
            const pick = await ctx.ui.select('Tools declared to the model', [
                'Restore automatic tool selection',
                ...labels,
            ]);
            if (!pick) return;
            if (pick === 'Restore automatic tool selection') {
                state.tools = null;
                undo.length = 0;
                save(ctx);
                return;
            }
            const n = all[labels.indexOf(pick)].name;
            state.tools = active.includes(n) ? active.filter((x: string) => x !== n) : [...active, n];
            undo.length = 0;
            save(ctx);
        }
    }
    async function snapshotMenu(ctx: ExtensionContext) {
        const opts = ['Save current state', ...snapshots.map((s, i) => `${i + 1}. Restore ${s.name}`)];
        const pick = await ctx.ui.select('Context snapshots', opts);
        if (!pick) return;
        if (pick === opts[0]) {
            const name = await ctx.ui.input('Snapshot name:', 'checkpoint');
            if (name === undefined) return;
            save(ctx, name || 'checkpoint');
            undo.length = 0;
        } else if (
            await ctx.ui.confirm(
                'Restore snapshot?',
                'Only context settings change; files and native compaction are not reverted.',
            )
        ) {
            const target = copy(snapshots[opts.indexOf(pick) - 1].state);
            state = reconcile(target, source(ctx));
            save(ctx, 'Before restore');
            undo.length = 0;
        }
    }
    async function edit(
        ctx: ExtensionContext,
        turn: ReturnType<typeof groups>[number],
        revision: string,
        original = false,
    ) {
        if (turn.protected || state.pinned.includes(turn.id)) {
            ctx.ui.notify('Unprotect or select an earlier turn.', 'warning');
            return;
        }
        const ms = turn.messages.filter(editable);
        if (!ms.length) {
            ctx.ui.notify('No editable plain-text messages in this turn.', 'warning');
            return;
        }
        const opts = ms.map(
            (message, i: number) => `${i + 1}. ${message.role}: ${clean(text(message)).slice(0, 100)}`,
        );
        const pick = await ctx.ui.select('Edit text in active projection', opts);
        if (!pick) return;
        const message = ms[opts.indexOf(pick)],
            id = key(message);
        const choice = original ? 'Restore original' : 'Replace text';
        if (choice === 'Restore original') apply(ctx, { action: 'original', id, revision });
        else if (choice === 'Replace text') {
            const value = await ctx.ui.editor('Replace model-visible text', state.edits[id] ?? text(message));
            if (value !== undefined) apply(ctx, { action: 'edit', id, value, revision });
        }
    }
    async function compact(
        ctx: ExtensionContext,
        turns: ReturnType<typeof groups>,
        i: number,
        revision: string,
    ) {
        const targets = eligible(turns, state, i);
        if (!targets.length) {
            ctx.ui.notify('No eligible turns before this boundary.', 'warning');
            return;
        }
        const draft = targets
            .map((turn) =>
                turn.messages
                    .map(
                        (message) =>
                            `${message.role}: ${clean(state.edits[key(message)] ?? text(message)).slice(0, 240)}`,
                    )
                    .join('\n'),
            )
            .join('\n\n');
        const summary = await ctx.ui.editor('Review summary through selected turn', draft);
        if (summary === undefined || !summary.trim()) return;
        if (
            !(await ctx.ui.confirm(
                'Summarize through this turn?',
                `${targets.length} turns. Replaces the previous summary.`,
            ))
        )
            return;
        apply(ctx, { action: 'compact', id: turns[i].id, value: summary, revision });
    }
    async function dashboard(ctx: ExtensionContext) {
        sync(ctx);
        if (!ctx.hasUI || !ctx.isIdle()) {
            ctx.ui.notify('Open the context manager while Pi is idle in interactive mode.', 'warning');
            return;
        }
        let index = 0,
            forgotten = false;
        while (true) {
            const revision = view(ctx).revision;
            const raw = source(ctx).filter((message) => message.role !== 'system');
            const allTurns = groups(raw);
            const turns = allTurns.filter((turn) => Boolean(hidden(turn, state)) === forgotten);
            index = Math.max(0, Math.min(index, turns.length - 1));
            const result = await chooseTurn(ctx, raw, turns, index, state, warning, forgotten);
            if (!result || result.action === 'q') return;
            index = result.index;
            const turn = turns[result.index];
            try {
                switch (result.action) {
                    case 'tab':
                        forgotten = !forgotten;
                        index = 0;
                        break;
                    case '?':
                        await ctx.ui.editor(
                            'Context Tower help',
                            help +
                                '\n\ng Skills   t Tools   n Snapshots   b Remove summary   z Reset settings',
                        );
                        break;
                    case 'f':
                    case 'r':
                        if (turn && forgotten === (result.action === 'r'))
                            apply(ctx, { action: actions[result.action], id: turn.id, revision });
                        break;
                    case 'p':
                        if (turn && !forgotten) apply(ctx, { action: 'pin', id: turn.id, revision });
                        break;
                    case 'e':
                    case 'o':
                        if (turn && !forgotten) await edit(ctx, turn, revision, result.action === 'o');
                        break;
                    case 'v':
                        if (turn)
                            await ctx.ui.editor(
                                'Inspect turn — changes are discarded',
                                turn.messages
                                    .map(
                                        (message) =>
                                            `${message.role}:\n${forgotten || turn.protected || state.pinned.includes(turn.id) ? text(message) : (state.edits[key(message)] ?? text(message))}`,
                                    )
                                    .join('\n\n'),
                            );
                        break;
                    case 's':
                        if (turn && !forgotten)
                            await compact(ctx, allTurns, allTurns.indexOf(turn), revision);
                        break;
                    case 'g':
                        await skillMenu(ctx);
                        break;
                    case 't':
                        await toolMenu(ctx);
                        break;
                    case 'n':
                        await snapshotMenu(ctx);
                        break;
                    case 'u':
                        apply(ctx, { action: 'undo', revision });
                        break;
                    case 'b':
                        apply(ctx, { action: 'undoCompact', revision });
                        break;
                    case 'z':
                        if (await ctx.ui.confirm('Reset settings?', 'Original session remains unchanged.')) {
                            apply(ctx, { action: 'reset', revision });
                        }
                        break;
                }
            } catch (e: any) {
                ctx.ui.notify(e.message, 'warning');
            }
        }
    }
    for (const command of ['context-tower', 'context-manager'])
        pi.registerCommand(command, {
            description: 'Context Tower dashboard, summaries, skills and snapshots',
            handler: async (_: string, ctx: ExtensionCommandContext) => {
                await ctx.waitForIdle();
                await dashboard(ctx);
            },
        });
    pi.registerShortcut('ctrl+alt+m', { description: 'Open Context Tower', handler: dashboard });
}

function chooseTurn(
    ctx: ExtensionContext,
    raw: ReturnType<ExtensionContext['sessionManager']['buildSessionProjection']>['messages'],
    turns: ReturnType<typeof groups>,
    index: number,
    state: Projection,
    warning: string,
    forgotten: boolean,
) {
    let confirm = '';
    return ctx.ui.custom<{ action: string; index: number }>((tui, theme, _keys, done) => ({
        invalidate() {},
        render(width: number) {
            const line = (s: string) =>
                clean(s)
                    .replace(/[^\x20-\x7e]/g, '?')
                    .slice(0, Math.max(1, width));
            const cap = ctx.model?.contextWindow ?? 0,
                usage = ctx.getContextUsage?.()?.tokens;
            const projected = estimate(compile(raw, state)),
                original = estimate(raw);
            const rows = [
                `CONTEXT TOWER  |  ${forgotten ? 'Forgotten' : 'Active'}  |  ${turns.length} turns`,
                `Conversation estimate: ${projected} / ${original} original tokens`,
                `Pi reported usage: ${usage ?? 'unknown'} / ${cap || 'unknown'} (includes prompt/tools)`,
                forgotten
                    ? 'Enter Inspect | r Restore | Tab Active'
                    : 'Enter Inspect | f Forget | p Protect | e Edit | o Original | s Summarize | Tab Forgotten',
                'u Undo | g Skills | t Tools | n Snapshots | b Remove summary | z Reset settings | ? Help | Esc Back',
                ...(confirm
                    ? [
                          confirm +
                              ' again to ' +
                              (confirm === 'f'
                                  ? 'forget this entire turn'
                                  : confirm === 'r'
                                    ? 'restore this turn'
                                    : 'restore original text') +
                              ' · Esc Cancel',
                      ]
                    : []),
            ];
            if (warning) rows.push(warning);
            const max = Math.max(1, Math.min(12, (process.stdout.rows || 24) - 11));
            const start = Math.max(0, Math.min(index - Math.floor(max / 2), turns.length - max));
            for (let j = start; j < Math.min(turns.length, start + max); j++) {
                const turn = turns[j];
                const flag = turn.protected
                    ? 'LOCK'
                    : state.pinned.includes(turn.id)
                      ? 'PROT'
                      : hidden(turn, state)
                        ? 'OUT '
                        : ' ON ';
                rows.push(
                    `${j === index ? '>' : ' '} ${flag} ${String(j + 1).padStart(3)} ${estimate(turn.messages).toString().padStart(6)}t ${text(turn.messages[0]) || turn.messages[0].role}`,
                );
            }
            if (!turns.length)
                rows.push(
                    forgotten
                        ? 'No forgotten turns'
                        : 'No conversation turns yet. Skills and tools are available.',
                );
            return rows.map((s, j) => (j === 0 ? theme.fg('accent', line(s)) : line(s)));
        },
        handleInput(data: string) {
            const key = shortcut(data);
            if (confirm && key !== confirm) {
                confirm = '';
                tui.requestRender();
                if (data === '\x1b' || data === 'q') return;
            }
            if (data === '\x1b[A' || data === 'k') {
                index = Math.max(0, index - 1);
                tui.requestRender();
                return;
            }
            if (data === '\x1b[B' || data === 'j') {
                index = Math.max(0, Math.min(turns.length - 1, index + 1));
                tui.requestRender();
                return;
            }
            if (data === '\x1b' || data === 'q') {
                done({ action: 'q', index });
                return;
            }
            if (data === '\t') return done({ action: 'tab', index });
            if (key.length !== 1 || !'froepvsgtnubz?'.includes(key)) return;
            if (forgotten ? 'fopes'.includes(key) : key === 'r') return;
            if ('fro'.includes(key) && confirm !== key) {
                confirm = key;
                tui.requestRender();
                return;
            }
            done({ action: key, index });
        },
    }));
}
