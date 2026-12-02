/**
 * Starts Michel Code from the repo's current code. Run by "Michel Code.exe"
 * (or `node desktop/launch.mjs`) at every launch:
 *   1. `npm install` when package.json / package-lock.json changed (visible window),
 *   2. build from the sources (esbuild, about a second),
 *   3. start Electron and exit. A second launch just brings the window back.
 * Errors are shown in a dialog and written to %TEMP%\michel-code\launch.log.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32';
const logDir = join(tmpdir(), 'michel-code');
mkdirSync(logDir, { recursive: true });
const logFile = join(logDir, 'launch.log');
writeFileSync(logFile, `${new Date().toISOString()} launch from ${here}\n`);
const log = msg => appendFileSync(logFile, `${msg}\n`);

function fail(msg) {
  log(`ERREUR: ${msg}`);
  if (win) {
    // -EncodedCommand (UTF-16LE, base64): no quoting problem with newlines, quotes or accents.
    const text = `${msg}\n\nDétails : ${logFile}`.replace(/'/g, "''");
    const ps = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${text}', 'Michel Code', 'OK', 'Error') | Out-Null`;
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')]);
  } else console.error(msg);
  process.exit(1);
}

const mtime = p => (existsSync(p) ? statSync(p).mtimeMs : 0);

// 1. Dependencies: npm writes node_modules/.package-lock.json after each install.
const marker = join(here, 'node_modules', '.package-lock.json');
const needsInstall = !existsSync(marker)
  || !existsSync(join(here, 'node_modules', 'electron', 'path.txt'))
  || mtime(join(here, 'package.json')) > mtime(marker)
  || mtime(join(here, 'package-lock.json')) > mtime(marker) + 2000;
if (needsInstall) {
  log('npm install (dépendances absentes ou modifiées)');
  const r = win
    // Visible window: the first install downloads Electron and takes a minute or two.
    // The command line is written as is (windowsVerbatimArguments): cmd.exe has its own quoting rules.
    ? spawnSync('cmd.exe', ['/d /c start "Michel Code - installation" /wait cmd.exe /d /c "echo Installation des dependances de Michel Code... & npm install || (echo. & echo Echec de npm install. & pause & exit /b 1)"'],
        { cwd: here, windowsHide: false, windowsVerbatimArguments: true })
    : spawnSync('npm', ['install'], { cwd: here, stdio: 'inherit' });
  if (r.status !== 0 || !existsSync(marker)) fail("L'installation des dépendances (npm install) a échoué.");
}

// 2. Build from the current sources.
try {
  process.chdir(here);
  await import(pathToFileURL(join(here, 'build.mjs')).href);
  log('build ok');
} catch (e) {
  fail(`La construction de Michel Code a échoué :\n${String(e?.message ?? e).slice(0, 1500)}`);
}

// 3. Start Electron, detached, and leave.
let electron;
try { electron = createRequire(import.meta.url)('electron'); } catch { fail('Electron est introuvable dans desktop/node_modules.'); }
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', ...process.argv.slice(2)], { cwd: here, env, detached: true, stdio: 'ignore', windowsHide: false });
child.on('error', e => fail(`Impossible de démarrer Electron : ${e.message}`));
child.unref();
log(`electron lancé (pid ${child.pid})`);
setTimeout(() => process.exit(0), 300);
