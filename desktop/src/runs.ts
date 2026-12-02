/**
 * RUNNER: starts the projects of a repo — .NET launch profiles (launchSettings.json)
 * and npm scripts (package.json) — keeps their logs (memory + a file), and opens
 * the log file in a separate Windows Terminal that follows it.
 */
import { EventEmitter } from 'node:events';
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, existsSync, readFileSync, readdirSync, type WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { discoverTargets, parseLooseJson } from '../../src/core/dotnet.js';

export type RunTarget = {
  id: string;
  kind: 'dotnet' | 'npm';
  root: string;          // the repo the target was found in
  project: string;       // project / package name
  profile: string;       // launch profile / npm script
  cwd: string;
  csproj?: string;
  detail?: string;       // environment, or the script's command line
  urls?: string;
};
export type RunStatus = 'building' | 'running' | 'stopping' | 'stopped' | 'failed';

const MAX_LINES = 2000;
const LOG_DIR = join(tmpdir(), 'michel-code', 'logs');
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g, '').replace(/\r/g, '');
const SKIP = new Set(['node_modules', '.git', 'bin', 'obj', 'dist', 'build', '.next', '.nuxt', 'out', 'coverage', '.vs', '.idea']);

/** npm scripts of every package.json in the repo (root and 2 levels below). */
function npmTargets(root: string): RunTarget[] {
  const out: RunTarget[] = [];
  const walk = (dir: string, depth: number) => {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const json = JSON.parse(readFileSync(pkg, 'utf8').replace(/^﻿/, ''));
        const name = typeof json.name === 'string' && json.name ? json.name : basename(dir);
        for (const [script, cmd] of Object.entries<string>(json.scripts ?? {})) {
          if (/^(pre|post)/.test(script) && json.scripts[script.replace(/^(pre|post)/, '')]) continue; // hooks of another script
          out.push({ id: `${pkg}::${script}`, kind: 'npm', root, project: name, profile: script, cwd: dir, detail: String(cmd) });
        }
      } catch { /* invalid package.json */ }
    }
    if (depth >= 2) return;
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.')) walk(join(dir, e.name), depth + 1);
  };
  walk(root, 0);
  return out;
}

/** Everything that can be started in a repo. */
export async function findTargets(root: string): Promise<RunTarget[]> {
  const dotnet = (await discoverTargets(root).catch(() => [])).map<RunTarget>(t => ({
    id: t.id, kind: 'dotnet', root, project: t.project, profile: t.profile, cwd: dirname(t.csproj), csproj: t.csproj,
    detail: t.environment, urls: t.urls,
  }));
  return [...dotnet, ...npmTargets(root)];
}

/**
 * How to start a .NET profile. `dotnet run --launch-profile` reads launchSettings.json as strict JSON:
 * with comments (accepted by Visual Studio) or trailing commas it ignores the profile and starts the app
 * without its variables. In that case Michel Code applies the profile itself: --no-launch-profile, plus
 * the profile's environment variables, its applicationUrl (ASPNETCORE_URLS) and its commandLineArgs.
 */
export function dotnetCommand(t: RunTarget): { args: string[]; env: Record<string, string>; note?: string } {
  const base = ['run', '--project', t.csproj!];
  const file = join(dirname(t.csproj!), 'Properties', 'launchSettings.json');
  let text: string;
  try { text = readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return { args: [...base, '--launch-profile', t.profile], env: {} }; }
  try { JSON.parse(text); return { args: [...base, '--launch-profile', t.profile], env: {} }; } catch { /* not strict JSON */ }
  let profile: Record<string, any> | undefined;
  try { profile = (parseLooseJson(text) as any)?.profiles?.[t.profile]; } catch { /* unreadable */ }
  if (!profile) return { args: [...base, '--launch-profile', t.profile], env: {} };
  const env: Record<string, string> = { DOTNET_LAUNCH_PROFILE: t.profile };
  for (const [k, v] of Object.entries<any>(profile.environmentVariables ?? {})) env[k] = String(v);
  if (typeof profile.applicationUrl === 'string' && profile.applicationUrl && !env.ASPNETCORE_URLS) env.ASPNETCORE_URLS = profile.applicationUrl;
  const extra = typeof profile.commandLineArgs === 'string' ? splitArgs(profile.commandLineArgs) : [];
  return {
    args: [...base, '--no-launch-profile', ...(extra.length ? ['--', ...extra] : [])],
    env,
    note: `launchSettings.json n'est pas du JSON strict (commentaires ?) : dotnet run ne lirait pas le profil, Michel Code l'applique (${Object.keys(env).length} variables${env.ASPNETCORE_URLS ? `, ${env.ASPNETCORE_URLS}` : ''})`,
  };
}
const splitArgs = (s: string) => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);

/** One running (or finished) target: its process, status and logs. */
export class Run extends EventEmitter {
  status: RunStatus = 'building';
  urls: string[] = [];
  lines: string[] = [];
  exitCode: number | null = null;
  startedAt = Date.now();
  readonly logFile: string;
  private child?: ChildProcess;
  private log?: WriteStream;
  private partial = '';

  constructor(readonly target: RunTarget) {
    super();
    mkdirSync(LOG_DIR, { recursive: true });
    this.logFile = join(LOG_DIR, `${target.project}-${target.profile}.log`.replace(/[^\w.-]+/g, '_'));
  }

  get label() { return `${this.target.project} › ${this.target.profile}`; }
  get alive() { return this.status === 'building' || this.status === 'running' || this.status === 'stopping'; }

  start() {
    const t = this.target;
    this.status = t.kind === 'dotnet' ? 'building' : 'running';
    this.urls = [];
    this.exitCode = null;
    this.startedAt = Date.now();
    this.log?.end();
    this.log = createWriteStream(this.logFile, { flags: 'w' });
    const win = process.platform === 'win32';
    let child: ChildProcess;
    const env = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', FORCE_COLOR: '1' };
    if (t.kind === 'dotnet') {
      const cmd = dotnetCommand(t);
      if (cmd.note) this.push(`ℹ ${cmd.note}`);
      this.push(`$ dotnet ${cmd.args.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
      child = spawn('dotnet', cmd.args, { cwd: t.cwd, env: { ...env, ...cmd.env }, detached: !win, windowsHide: true });
    } else {
      this.push(`$ npm run ${t.profile}  (${t.cwd})`);
      // npm is npm.cmd on Windows: it needs a shell. The script name is quoted.
      child = spawn(win ? `npm run "${t.profile.replace(/"/g, '')}"` : 'npm', win ? [] : ['run', t.profile], { cwd: t.cwd, env, shell: win, detached: !win, windowsHide: true });
    }
    this.child = child;
    child.stdout?.on('data', d => this.onData(d));
    child.stderr?.on('data', d => this.onData(d));
    child.on('error', err => { this.push(`✕ ${err.message}`); this.status = 'failed'; this.emit('change'); });
    child.on('exit', code => {
      if (this.partial) { this.push(stripAnsi(this.partial)); this.partial = ''; }
      this.exitCode = code;
      this.status = this.status === 'stopping' || code === 0 ? 'stopped' : 'failed';
      this.push(this.status === 'stopped' ? '■ arrêté' : `✕ terminé avec le code ${code}`);
      this.log?.end();
      this.child = undefined;
      this.emit('change');
    });
    this.emit('change');
  }

  private onData(chunk: Buffer) {
    const text = this.partial + chunk.toString('utf8');
    const parts = text.split('\n');
    this.partial = parts.pop() ?? '';
    for (const raw of parts) {
      this.log?.write(raw.replace(/\r$/, '') + '\n'); // the file keeps the colours (for Windows Terminal)
      const line = stripAnsi(raw);
      this.lines.push(line);
      // URLs the app listens on: ASP.NET "Now listening on:", Vite/Next "Local:", any localhost URL.
      for (const m of line.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::\])(?::\d+)?[^\s,;'")]*/g)) {
        const url = m[0].replace(/\/$/, '').replace('0.0.0.0', 'localhost').replace('[::]', 'localhost');
        if (!this.urls.includes(url) && this.urls.length < 4) this.urls.push(url);
      }
      if (this.status === 'building' && (/Now listening on:|Application started|Hosting environment|^info:/i.test(line))) this.status = 'running';
      if (/error [A-Z]+\d+:|Build FAILED|La build a échoué/.test(line)) this.status = 'failed';
    }
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    this.emit('change');
  }

  private push(line: string) {
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    this.log?.write(line + '\n');
  }

  /** Stops the command AND what it started (otherwise the port stays taken). */
  stop(): Promise<void> {
    const child = this.child;
    if (!child?.pid) return Promise.resolve();
    this.status = 'stopping';
    this.emit('change');
    return new Promise(resolve => {
      child.once('exit', () => resolve());
      if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
      else {
        try { process.kill(-child.pid!, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
        setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }, 5000).unref();
      }
    });
  }

  /** At quit: no time to wait. */
  killNow() {
    const pid = this.child?.pid;
    if (!pid) return;
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-pid, 'SIGKILL');
    } catch { /* gone */ }
  }

  async restart() { await this.stop(); this.lines = []; this.start(); }
}

/** Command that opens a Windows Terminal following a log file. */
export function terminalCommand(run: Run): { file: string; args: string[] } {
  const title = run.label.replace(/[";]/g, '');
  const ps = `$Host.UI.RawUI.WindowTitle='${title.replace(/'/g, "''")}'; Get-Content -LiteralPath '${run.logFile.replace(/'/g, "''")}' -Encoding UTF8 -Tail 300 -Wait`;
  // `wt` separates its own commands with ";": escape them as "\;".
  return { file: 'wt.exe', args: ['-w', 'new', 'new-tab', '--title', title, 'powershell.exe', '-NoLogo', '-NoExit', '-Command', ps.replace(/;/g, '\\;')] };
}

export class Runner extends EventEmitter {
  runs: Run[] = [];
  private targets = new Map<string, Promise<RunTarget[]>>();

  list(root: string, refresh = false) {
    if (refresh || !this.targets.has(root)) this.targets.set(root, findTargets(root).catch(() => []));
    return this.targets.get(root)!;
  }

  async start(root: string, targetId: string) {
    const existing = this.runs.find(r => r.target.id === targetId);
    if (existing) { void existing.restart(); return existing; }
    const target = (await this.list(root)).find(t => t.id === targetId);
    if (!target) return undefined;
    const run = new Run(target);
    run.on('change', () => this.emit('change'));
    this.runs.push(run);
    run.start();
    return run;
  }

  find(id: string) { return this.runs.find(r => r.target.id === id); }

  remove(id: string) {
    const r = this.find(id);
    if (!r || r.alive) return;
    this.runs = this.runs.filter(x => x !== r);
    this.emit('change');
  }

  killAll() { for (const r of this.runs) r.killNow(); }
}
