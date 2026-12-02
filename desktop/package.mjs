// Packages the app into release/Michel Code-win32-x64/ ("Michel Code.exe" + Electron runtime), then installs
// it to %LOCALAPPDATA%\Programs\Michel Code with a Start menu entry. The installed app starts directly:
// no Node, no npm install, no build at launch. Re-run after code changes.
import { packager } from '@electron/packager';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

await import('./build.mjs');
const [out] = await packager({
  dir: '.',
  out: 'release',
  overwrite: true,
  platform: 'win32',
  arch: 'x64',
  icon: 'assets/michel-code.ico',
  // node-pty loads .node files and runs winpty-agent.exe / conpty from its folder: no asar.
  asar: false,
  ignore: [
    /^\/(src|assets|release)(\/|$)/, /^\/(build|launch|package)\.mjs$/, /^\/(tsconfig\.json|README\.md|\.gitignore)$/,
    // The SDK's bundled claude.exe (~400 MB): unused, tabs run the user's own `claude`.
    /^\/node_modules\/@anthropic-ai\/claude-agent-sdk-[^/]+\//,
  ],
  win32metadata: { CompanyName: 'Paul', FileDescription: 'Michel Code', ProductName: 'Michel Code' },
});
console.log(`ok → ${out}`);

// Same folder and exe every time, so Start menu and taskbar pins keep working across updates.
const dest = join(process.env.LOCALAPPDATA, 'Programs', 'Michel Code');
const old = `${dest}.old`;
rmSync(old, { recursive: true, force: true });
if (existsSync(dest)) {
  try { renameSync(dest, old); } catch {
    console.error('Michel Code (version installée) est ouvert : ferme-le, puis relance npm run package.');
    process.exit(1);
  }
}
cpSync(out, dest, { recursive: true });
rmSync(old, { recursive: true, force: true });

const exe = join(dest, 'Michel Code.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const r = spawnSync(exe, ['--write-shortcut'], { env });
if (r.status !== 0) { console.error('Raccourci du menu Démarrer non créé.'); process.exit(1); }
console.log(`installé → ${exe} (menu Démarrer : Michel Code)`);
