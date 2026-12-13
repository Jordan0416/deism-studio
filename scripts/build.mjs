// Bundles main, preload and renderer with esbuild into dist/.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'renderer'), { recursive: true });

const common = { bundle: true, sourcemap: false, logLevel: 'info', target: 'es2023', legalComments: 'none' };
// The main process refuses to elevate a helper whose hash differs from this.
const helperSha = createHash('sha256').update(readFileSync(join(root, 'resources/elevated-helper.ps1'))).digest('hex');
// The PC checker goes inside the relay Worker; Deism carries the Worker's
// code (for "Copy relay code") and the checker (for check files without a relay).
const checker = readFileSync(join(root, 'resources/DeismPCCheck.ps1'), 'utf8').replace(/\r\n/g, '\n');
await build({
  ...common,
  logLevel: 'warning',
  entryPoints: [join(root, 'src/relay/worker.ts')],
  outfile: join(dist, 'relay-worker.js'),
  platform: 'neutral',
  format: 'esm',
  define: { __CHECKER_PS1__: JSON.stringify(checker) },
});
const relayWorker = readFileSync(join(dist, 'relay-worker.js'), 'utf8');

await Promise.all([
  build({
    ...common,
    entryPoints: [join(root, 'src/main/main.ts')],
    outfile: join(dist, 'main/main.js'),
    platform: 'node',
    format: 'cjs',
    // Native/runtime modules stay in node_modules (koffi ships a .node binary).
    external: ['electron', 'koffi', 'electron-updater'],
    define: { __HELPER_SHA256__: JSON.stringify(helperSha), __CHECKER_PS1__: JSON.stringify(checker), __RELAY_WORKER__: JSON.stringify(relayWorker) },
  }),
  build({
    ...common,
    entryPoints: [join(root, 'src/preload/preload.ts')],
    outfile: join(dist, 'preload/preload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: [join(root, 'src/preload/overlay-preload.ts')],
    outfile: join(dist, 'preload/overlay-preload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: [join(root, 'src/renderer/overlay.ts')],
    outfile: join(dist, 'renderer/overlay.js'),
    platform: 'browser',
    format: 'iife',
  }),
  build({
    ...common,
    entryPoints: [join(root, 'src/renderer/app.ts')],
    outfile: join(dist, 'renderer/app.js'),
    platform: 'browser',
    format: 'iife',
  }),
]);

for (const f of ['index.html', 'styles.css', 'overlay.html', 'overlay.css']) {
  cpSync(join(root, 'src/renderer', f), join(dist, 'renderer', f));
}
console.log('build complete -> dist/');
