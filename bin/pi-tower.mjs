#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.includes('--demo')) {
    const r = spawnSync(process.execPath, [join(root, 'bin/sidebar.mjs'), '--demo'], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
}
if (process.argv.includes('--help')) {
    console.log(
        'pi-tower [Pi arguments...]\n  --demo   standalone sidebar only, no Pi required\nRequires Pi 1.10 and Node 22.19+ (Ubuntu WSL on Windows). Press F4 for context, Esc to return.',
    );
    process.exit(0);
}
if (process.platform === 'win32') {
    const script = spawnSync(
        'wsl.exe',
        ['-d', 'Ubuntu', '--exec', 'wslpath', '-u', join(root, 'bin/pi-tower-wsl')],
        { encoding: 'utf8' },
    );
    if (script.status !== 0) {
        console.error('Ubuntu WSL is required for Pi + Context Tower.');
        process.exit(1);
    }
    const result = spawnSync(
        'wsl.exe',
        ['-d', 'Ubuntu', '--exec', 'bash', script.stdout.trim(), ...process.argv.slice(2)],
        { stdio: 'inherit' },
    );
    process.exit(result.status ?? 1);
}
const pi = process.env.PI_BIN || 'pi';
const args = ['--tui-mode', 'fullscreen', '-e', join(root, 'extensions/agent.ts'), ...process.argv.slice(2)];
const result = spawnSync(pi, args, { stdio: 'inherit' });
if (result.error) console.error('Unable to launch Pi. Install Pi or set PI_BIN. ' + result.error.message);
process.exitCode = result.status ?? 1;
