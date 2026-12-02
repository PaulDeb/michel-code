// Builds the app into dist/: main (Node, ESM), preload (CJS), page (browser bundle).
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: 'warning' };
await Promise.all([
  build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.mjs', platform: 'node', format: 'esm',
    external: ['electron', 'node-pty', '@anthropic-ai/claude-agent-sdk'] }),
  build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/app.ts'], outfile: 'dist/renderer.js', platform: 'browser', format: 'iife' }),
]);
copyFileSync('src/renderer/index.html', 'dist/index.html');
copyFileSync('src/renderer/styles.css', 'dist/styles.css');
copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css');
copyFileSync('src/ccp-bridge.cjs', 'dist/ccp-bridge.cjs');
copyFileSync('assets/michel-code.ico', 'dist/michel-code.ico');
copyFileSync('assets/michel-code.png', 'dist/michel-code.png');
copyFileSync('assets/michel-code-icon.svg', 'dist/michel-code-icon.svg');
console.log('build ok → dist/');
