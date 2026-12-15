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
import { serve } from '../src/bridge.mjs';
import { createHash } from 'node:crypto';
const TYPE = 'visual-context-manager/v1';
export default function (pi: any) {
    installManager(pi);
}

export function installManager(pi: any, attach?: Function) {
    let state: any = empty(),
        snapshots: any[] = [],
        catalog: any[] = [],
        sessionId = '',
        warning = '',
        toolBaseline: string[] | null = null;
    let stopBridge: any = null,
        baseline: any = null,
        pending: any = null,
        observed: any = null,
        busy = false,
        bridgeCtx: any = null;
    const undo: any[] = [];
    function restore(ctx: any) {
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
        for (const e of ctx.sessionManager.getBranch())
            if (e.type === 'custom' && e.customType === TYPE && e.data?.state?.version === 1) {
                state = copy(e.data.state);
                snapshots = copy(e.data.snapshots ?? []);
            }
        catalog = ctx.getSystemPromptOptions?.()?.skills ?? [];
    }
    function sync(ctx: any) {
        if (sessionId !== ctx.sessionManager.getSessionId()) restore(ctx);
    }
    function save(ctx: any) {
        pi.appendEntry(TYPE, { state: copy(state), snapshots: copy(snapshots) });
        status(ctx);
        panel?.update('settings');
    }
    function status(ctx: any) {
        if (!attach)
            ctx.ui.setStatus?.(
                'vcm',
                `VCM ${state.hidden.length} hidden · ${state.pinned.length} pinned${state.compact ? ' · compacted' : ''}`,
            );
    }
    function source(ctx: any) {
        return ctx.sessionManager.buildSessionProjection().messages;
    }
    function modelKey(ctx: any) {
        return `${ctx.model?.provider ?? 'unknown'}/${ctx.model?.id ?? 'unknown'}`;
    }
    function metadata(ctx: any) {
        let system: any, tools: any;
        try {
            system = ctx.getSystemPrompt?.();
            const active = new Set(pi.getActiveTools());
            tools = pi
                .getAllTools()
                .filter((t: any) => active.has(t.name))
                .map((t: any) => ({ name: t.name, description: t.description, parameters: t.parameters }));
        } catch {}
        return { system, tools, model: modelKey(ctx), capacity: ctx.model?.contextWindow ?? 0 };
    }
    function view(ctx: any) {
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
    function handle(req: any) {
        const ctx = bridgeCtx;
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
    function apply(ctx: any, req: any) {
        if (busy || !ctx.isIdle()) throw Error('Pi is running; edits are allowed only while idle');
        if (req.revision !== view(ctx).revision) throw Error('Context changed; select again');
        const before = state;
        if (req.action === 'undo' && !undo.length) throw Error('Nothing to undo');
        const next = req.action === 'undo' ? undo.at(-1) : mutate(source(ctx), state, req);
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
    function startBridge(ctx: any) {
        bridgeCtx = ctx;
        const path = process.env.PI_CONTEXT_TOWER_SOCKET;
        if (!path) return;
        try {
            stopBridge?.();
            stopBridge = serve(path, handle, (e: any) =>
                ctx.ui.notify('Tower bridge: ' + e.message, 'warning'),
            );
        } catch (e: any) {
            ctx.ui.notify('Tower bridge: ' + e.message, 'warning');
        }
    }
    let panel: any;
    pi.on('session_start', (_: any, ctx: any) => {
        restore(ctx);
        status(ctx);
        bridgeCtx = ctx;
        if (attach && ctx.hasUI) panel = attach(ctx, handle);
        else if (!attach) startBridge(ctx);
    });
    if (attach) {
        for (const name of [
            'agent_start',
            'agent_end',
            'message_start',
            'message_update',
            'message_end',
            'session_tree',
            'session_compact',
            'model_select',
            'before_provider_request',
            'tool_execution_end',
        ]) {
            pi.on(name, (event: any, ctx: any) => {
                bridgeCtx = ctx;
                panel?.update(name, event.message);
            });
        }
    }
    pi.on('session_shutdown', () => {
        panel?.dispose();
        panel = null;
        stopBridge?.();
        stopBridge = null;
        bridgeCtx = null;
    });
    pi.on('agent_start', (_: any, ctx: any) => {
        bridgeCtx = ctx;
        busy = true;
    });
    pi.on('agent_end', (_: any, ctx: any) => {
        bridgeCtx = ctx;
        busy = false;
    });
    pi.on('model_select', (_: any, ctx: any) => {
        bridgeCtx = ctx;
    });
    pi.on('before_provider_request', (_: any, ctx: any) => {
        if (pending && pending.model === modelKey(ctx)) baseline = pending;
    });
    pi.on('message_end', (event: any, ctx: any) => {
        bridgeCtx = ctx;
        const m = event.message;
        if (m?.role === 'assistant' && m.usage && Number.isFinite(m.usage.cacheRead))
            observed = { tokens: m.usage.cacheRead, model: modelKey(ctx), input: m.usage.input ?? null };
    });
    pi.on('session_tree', (_: any, ctx: any) => {
        restore(ctx);
        status(ctx);
    });
    pi.on('context', (event: any, ctx: any) => {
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
    pi.on('before_agent_start', (event: any, ctx: any) => {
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
                    ctx.ui.notify('VCM: structured skill API unavailable; upgrade Pi.', 'warning');
            } catch (e: any) {
                ctx.ui.notify('VCM skill load failed: ' + e.message, 'warning');
            }
        }
        if (state.tools === null && toolBaseline !== null) {
            pi.setActiveTools(toolBaseline);
            toolBaseline = null;
        }
        if (state.tools !== null) {
            if (toolBaseline === null) toolBaseline = pi.getActiveTools().slice();
            const known = new Set(pi.getAllTools().map((t: any) => t.name));
            pi.setActiveTools(state.tools.filter((n: string) => known.has(n)));
        }
    });
    pi.on('session_compact', (_: any, ctx: any) => {
        warning = 'Native Pi compaction occurred. Old projection entries may no longer be available.';
        ctx.ui.notify(warning, 'warning');
    });
    async function skillMenu(ctx: any) {
        while (true) {
            const available = catalog.length ? catalog : (ctx.getSystemPromptOptions?.()?.skills ?? []);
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
    async function toolMenu(ctx: any) {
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
    async function snapshotMenu(ctx: any) {
        const opts = ['Save current state', ...snapshots.map((s, i) => `${i + 1}. Restore ${s.name}`)];
        const pick = await ctx.ui.select('Context snapshots', opts);
        if (!pick) return;
        if (pick === opts[0]) {
            const name = await ctx.ui.input('Snapshot name:', 'checkpoint');
            if (name === undefined) return;
            snapshots.push({ name: name || 'checkpoint', state: copy(state) });
            undo.length = 0;
            save(ctx);
        } else if (
            await ctx.ui.confirm(
                'Restore snapshot?',
                'Only context settings change; files and native compaction are not reverted.',
            )
        ) {
            const target = copy(snapshots[opts.indexOf(pick) - 1].state);
            snapshots.push({ name: 'Before restore', state: copy(state) });
            state = target;
            undo.length = 0;
            save(ctx);
        }
    }
    async function edit(ctx: any, g: any, revision: string) {
        if (g.protected || state.pinned.includes(g.id)) {
            ctx.ui.notify('Unpin or select an earlier turn.', 'warning');
            return;
        }
        const ms = g.messages.filter(editable);
        if (!ms.length) {
            ctx.ui.notify('No editable plain-text messages in this turn.', 'warning');
            return;
        }
        const opts = ms.map((m: any, i: number) => `${i + 1}. ${m.role}: ${clean(text(m)).slice(0, 100)}`);
        const pick = await ctx.ui.select('Edit text in active projection', opts);
        if (!pick) return;
        const m = ms[opts.indexOf(pick)],
            id = key(m);
        const choice = await ctx.ui.select('Edit entry', ['Replace text', 'Restore original']);
        if (choice === 'Restore original') apply(ctx, { action: 'original', id, revision });
        else if (choice === 'Replace text') {
            const value = await ctx.ui.editor('Replace model-visible text', state.edits[id] ?? text(m));
            if (value !== undefined) apply(ctx, { action: 'edit', id, value, revision });
        }
    }
    async function compact(ctx: any, gs: any[], i: number, revision: string) {
        const targets = eligible(gs, state, i);
        if (!targets.length) {
            ctx.ui.notify('No eligible turns before this boundary.', 'warning');
            return;
        }
        const draft = targets
            .map((g: any) =>
                g.messages
                    .map((m: any) => `${m.role}: ${clean(state.edits[key(m)] ?? text(m)).slice(0, 240)}`)
                    .join('\n'),
            )
            .join('\n\n');
        const summary = await ctx.ui.editor(
            'Review summary; selected turns will be hidden, not deleted',
            draft,
        );
        if (summary === undefined || !summary.trim()) return;
        if (
            !(await ctx.ui.confirm(
                'Apply reversible compaction?',
                `${targets.length} turns; previous projection compaction is replaced.`,
            ))
        )
            return;
        apply(ctx, { action: 'compact', id: gs[i].id, value: summary, revision });
    }
    async function dashboard(ctx: any) {
        sync(ctx);
        if (!ctx.hasUI || !ctx.isIdle()) {
            ctx.ui.notify('Open the context manager while Pi is idle in interactive mode.', 'warning');
            return;
        }
        let index = 0;
        while (true) {
            const revision = view(ctx).revision;
            const raw = source(ctx).filter((m: any) => m.role !== 'system');
            const gs = groups(raw);
            index = Math.max(0, Math.min(index, gs.length - 1));
            const result: any = await ctx.ui.custom((tui: any, theme: any, _keys: any, done: any) => ({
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
                        `VISUAL CONTEXT MANAGER  |  ${gs.length} turns`,
                        `Conversation estimate: ${projected} / ${original} original tokens`,
                        `Pi reported usage: ${usage ?? 'unknown'} / ${cap || 'unknown'} (includes prompt/tools)`,
                        'Up/down move | Space hide | p pin | e edit | v view | c compact',
                        's skills | t tools | n snapshots | u undo compaction | r reset | q exit',
                    ];
                    if (warning) rows.push(warning);
                    const max = Math.max(1, Math.min(12, (process.stdout.rows || 24) - 11));
                    const start = Math.max(0, Math.min(index - Math.floor(max / 2), gs.length - max));
                    for (let j = start; j < Math.min(gs.length, start + max); j++) {
                        const g = gs[j];
                        const flag = g.protected
                            ? 'LOCK'
                            : state.pinned.includes(g.id)
                              ? 'PIN '
                              : hidden(g, state)
                                ? 'OFF '
                                : ' ON ';
                        rows.push(
                            `${j === index ? '>' : ' '} ${flag} ${String(j + 1).padStart(3)} ${estimate(g.messages).toString().padStart(6)}t ${text(g.messages[0]) || g.messages[0].role}`,
                        );
                    }
                    if (!gs.length) rows.push('No conversation turns yet. Skills and tools are available.');
                    return rows.map((s, j) => (j === 0 ? theme.fg('accent', line(s)) : line(s)));
                },
                handleInput(data: string) {
                    if (data === '\x1b[A' || data === 'k') {
                        index = Math.max(0, index - 1);
                        tui.requestRender();
                        return;
                    }
                    if (data === '\x1b[B' || data === 'j') {
                        index = Math.max(0, Math.min(gs.length - 1, index + 1));
                        tui.requestRender();
                        return;
                    }
                    if (data === '\x1b' || data === 'q') {
                        done({ action: 'q' });
                        return;
                    }
                    if (' pevcstnur'.includes(data) && data.length === 1) done({ action: data, index });
                },
            }));
            if (!result || result.action === 'q') return;
            const g = gs[result.index];
            try {
                switch (result.action) {
                    case ' ':
                        if (g)
                            apply(ctx, { action: hidden(g, state) ? 'restore' : 'hide', id: g.id, revision });
                        break;
                    case 'p':
                        if (g) apply(ctx, { action: 'pin', id: g.id, revision });
                        break;
                    case 'e':
                        if (g) await edit(ctx, g, revision);
                        break;
                    case 'v':
                        if (g)
                            await ctx.ui.editor(
                                'View only — changes here are discarded',
                                g.messages.map((m: any) => `${m.role}:\n${text(m)}`).join('\n\n'),
                            );
                        break;
                    case 'c':
                        if (g) await compact(ctx, gs, result.index, revision);
                        break;
                    case 's':
                        await skillMenu(ctx);
                        break;
                    case 't':
                        await toolMenu(ctx);
                        break;
                    case 'n':
                        await snapshotMenu(ctx);
                        break;
                    case 'u':
                        apply(ctx, { action: 'undoCompact', revision });
                        break;
                    case 'r':
                        if (
                            await ctx.ui.confirm('Reset projection?', 'Original session remains unchanged.')
                        ) {
                            apply(ctx, { action: 'reset', revision });
                        }
                        break;
                }
            } catch (e: any) {
                ctx.ui.notify(e.message, 'warning');
            }
        }
    }
    pi.registerCommand('context-manager', {
        description: 'Visual context timeline, compaction, skills and snapshots',
        handler: async (_: string, ctx: any) => {
            await ctx.waitForIdle();
            await dashboard(ctx);
        },
    });
    pi.registerShortcut('ctrl+alt+m', { description: 'Open visual context manager', handler: dashboard });
}
