import test from 'node:test';
import assert from 'node:assert/strict';
import { installManager } from '../extensions/context-manager.ts';
test('native panel lifecycle, request transform, busy lock, cache baseline and undo', async () => {
    let handle;
    const request = async (req) => handle(req);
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
        on(k, f) {
            const previous = callbacks.get(k);
            callbacks.set(k, (...args) => {
                previous?.(...args);
                return f(...args);
            });
        },
        registerCommand(name, options) {
            commands.set(name, options.handler);
        },
        registerShortcut(key) {
            assert.equal(key, 'ctrl+alt+m');
        },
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
            custom: async (factory) => {
                let result;
                const widget = factory({ requestRender() {} }, { fg: (_, line) => line }, {}, (value) => {
                    result = value;
                });
                for (const input of choices.shift()) {
                    assert.equal(result, undefined);
                    widget.render(90);
                    widget.handleInput(input);
                }
                assert.ok(result);
                return result;
            },
        },
        waitForIdle: async () => {},
        getSystemPrompt: () => 'system',
        model: { provider: 'test', id: 'm', contextWindow: 1000 },
        isIdle: () => idle,
        hasUI: true,
    };
    const call = (name, event = {}) => callbacks.get(name)?.(event, ctx);
    installManager(pi, (_, handler) => {
        handle = handler;
        return { update() {}, dispose() {} };
    });
    assert.deepEqual([...commands.keys()].sort(), ['context-manager', 'context-tower']);
    try {
        call('session_start');
        let v = await request({ action: 'view' });
        assert.equal(v.prefix, null);
        call('context', { messages });
        call('before_provider_request', {});
        v = await request({ action: 'view' });
        assert.equal(v.prefix.tokens, v.total);
        const id = v.blocks.find((b) => b.type === 'query').id;
        idle = false;
        await assert.rejects(request({ action: 'hide', id, revision: v.revision }), /idle/);
        idle = true;
        v = await request({ action: 'hide', id, revision: v.revision });
        assert.equal(v.archived.length, 1);
        assert.equal(v.prefix.count, 2);
        assert.equal(call('context', { messages }).messages.length, 1);
        assert.equal(messages.length, 3);
        assert.equal(entries.length, 1);
        await assert.rejects(request({ action: 'undo', revision: 'stale' }), /changed/);
        v = await request({ action: 'undo', revision: v.revision });
        assert.equal(v.archived.length, 0);
        assert.equal(call('context', { messages }), undefined);
        call('message_end', { message: { role: 'assistant', usage: { cacheRead: 17, input: 20 } } });
        v = await request({ action: 'view' });
        assert.equal(v.observed.tokens, 17);
        choices.push(['j', 'f', 'f'], ['k', 'f', 'f'], ['q']);
        await commands.get('context-manager')('', ctx);
        assert.match(warnings.at(-1), /protected/);
        v = await request({ action: 'view' });
        assert.equal(v.archived.length, 1);
        choices.push(['\t'], ['r', 'r'], ['u'], ['q']);
        await commands.get('context-tower')('', ctx);
        assert.equal(handle({ action: 'view' }).archived.length, 1);
        v = await request({ action: 'undo', revision: v.revision });
        assert.equal(v.archived.length, 0);
    } finally {
        call('session_shutdown');
    }
});
