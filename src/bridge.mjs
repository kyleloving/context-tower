import net from 'node:net';
import { lstatSync, unlinkSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
export function serve(path, handle, onError = () => {}) {
    const dir = lstatSync(dirname(path));
    if (!dir.isDirectory() || dir.mode & 0o077 || dir.uid !== process.getuid())
        throw Error('Tower socket directory must be private and owned by current user');
    const sockets = new Set();
    const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => {});
        socket.setTimeout(3000, () => socket.destroy());
        let buffer = '',
            done = false;
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => {
            if (done) return;
            buffer += chunk;
            if (Buffer.byteLength(buffer) > 256 * 1024) {
                socket.destroy();
                return;
            }
            const i = buffer.indexOf('\n');
            if (i < 0) return;
            done = true;
            try {
                const req = JSON.parse(buffer.slice(0, i));
                const data = handle(req);
                socket.end(JSON.stringify({ ok: true, data }) + '\n');
            } catch (e) {
                socket.end(JSON.stringify({ ok: false, error: String(e.message ?? e) }) + '\n');
            }
        });
    });
    let listening = false;
    server.on('error', onError);
    server.listen(path, () => {
        listening = true;
        try {
            chmodSync(path, 0o600);
        } catch (e) {
            onError(e);
        }
    });
    server.unref();
    return () => {
        for (const s of sockets) s.destroy();
        if (listening) {
            server.close();
            try {
                unlinkSync(path);
            } catch {}
        } else
            server.once('listening', () => {
                server.close();
                try {
                    unlinkSync(path);
                } catch {}
            });
    };
}
export function request(path, req) {
    return new Promise((resolve, reject) => {
        const s = net.createConnection(path);
        let b = '';
        s.setEncoding('utf8');
        s.setTimeout(2500, () => s.destroy(Error('Tower bridge timed out')));
        s.on('connect', () => s.write(JSON.stringify(req) + '\n'));
        s.on('error', reject);
        s.on('data', (c) => {
            b += c;
            if (b.length > 4 * 1024 * 1024) s.destroy(Error('Bridge response too large'));
        });
        s.on('end', () => {
            try {
                const r = JSON.parse(b);
                if (!r.ok) reject(Error(r.error));
                else resolve(r.data);
            } catch (e) {
                reject(e);
            }
        });
        s.on('close', () => {
            if (!b) reject(Error('Bridge closed'));
        });
    });
}
