import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request } from '../src/bridge.mjs';
import extension from '../extensions/context-manager.ts';
test(
    'extension lifecycle, request transform, busy lock, cache baseline and undo over IPC',
    { skip: process.platform === 'win32' && 'Requires Unix socket permissions' },
    async () => {
        const dir = mkdtempSync(join(tmpdir(), 'tower-adapter-')),
            socket = join(dir, 's');
        const old = process.env.PI_CONTEXT_TOWER_SOCKET;
        process.env.PI_CONTEXT_TOWER_SOCKET = socket;
        const callbacks = new Map(),
            commands = new Map(),
            choices = [],
            warnings = [],
            entries = [],
            messages = [
                { role: 'user', content: 'first', timestamp: 1 },
                { role: 'assistant', content: [{ type: 'text', text: 'reply' }], timestamp: 2 },
                { role: 'user', content: 'last', timestamp: 3 },
            ];
        let idle = true;
        const pi = {
            on: (k, f) => callbacks.set(k, f),
            registerCommand(name, options) {
                commands.set(name, options.handler);
            },
            registerShortcut() {},
            appendEntry(customType, data) {
                entries.push({ type: 'custom', customType, data });
            },
            getActiveTools: () => ['read'],
            getAllTools: () => [{ name: 'read', description: 'read file', parameters: {} }],
        };
        const ctx = {
            sessionManager: {
                getSessionId: () => 's',
                getBranch: () => entries,
                buildSessionProjection: () => ({ messages }),
            },
            ui: {
                setStatus() {},
                notify(message) {
                    warnings.push(message);
                },
                custom: async () => choices.shift(),
            },
            waitForIdle: async () => {},
            getSystemPrompt: () => 'system',
            model: { provider: 'test', id: 'm', contextWindow: 1000 },
            isIdle: () => idle,
            hasUI: true,
        };
        const call = (name, event = {}) => callbacks.get(name)?.(event, ctx);
        extension(pi);
        try {
            call('session_start');
            let v;
            for (let i = 0; i < 30; i++) {
                try {
                    v = await request(socket, { action: 'view' });
                    break;
                } catch {
                    await new Promise((r) => setTimeout(r, 20));
                }
            }
            assert.ok(v);
            assert.equal(v.prefix, null);
            call('context', { messages });
            call('before_provider_request', {});
            v = await request(socket, { action: 'view' });
            assert.equal(v.prefix.tokens, v.total);
            const id = v.blocks.find((b) => b.type === 'query').id;
            idle = false;
            await assert.rejects(request(socket, { action: 'hide', id, revision: v.revision }), /idle/);
            idle = true;
            v = await request(socket, { action: 'hide', id, revision: v.revision });
            assert.equal(v.archived.length, 1);
            assert.equal(v.prefix.count, 2);
            assert.equal(call('context', { messages }).messages.length, 1);
            assert.equal(messages.length, 3);
            assert.equal(entries.length, 1);
            await assert.rejects(request(socket, { action: 'undo', revision: 'stale' }), /changed/);
            v = await request(socket, { action: 'undo', revision: v.revision });
            assert.equal(v.archived.length, 0);
            assert.equal(call('context', { messages }), undefined);
            call('message_end', { message: { role: 'assistant', usage: { cacheRead: 17, input: 20 } } });
            v = await request(socket, { action: 'view' });
            assert.equal(v.observed.tokens, 17);
            choices.push({ action: ' ', index: 1 }, { action: ' ', index: 0 }, { action: 'q' });
            await commands.get('context-manager')('', ctx);
            assert.match(warnings.at(-1), /protected/);
            v = await request(socket, { action: 'view' });
            assert.equal(v.archived.length, 1);
            v = await request(socket, { action: 'undo', revision: v.revision });
            assert.equal(v.archived.length, 0);
        } finally {
            call('session_shutdown');
            if (old === undefined) delete process.env.PI_CONTEXT_TOWER_SOCKET;
            else process.env.PI_CONTEXT_TOWER_SOCKET = old;
            rmSync(dir, { recursive: true, force: true });
        }
    },
);
