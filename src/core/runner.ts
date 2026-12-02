import { EventEmitter } from 'node:events';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import type { LaunchTarget } from './dotnet.js';

export type RunStatus = 'building' | 'running' | 'stopping' | 'stopped' | 'failed';

const MAX_LINES = 2000;
const LOG_DIR = join(tmpdir(), 'cc-portrait', 'logs');
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/** One `dotnet run --launch-profile` process, its status and its logs. */
export class Run extends EventEmitter {
  status: RunStatus = 'building';
  listening: string[] = [];
  lines: string[] = [];
  exitCode: number | null = null;
  startedAt = Date.now();
  readonly logFile: string;
  private child?: ChildProcess;
  private log?: WriteStream;
  private partial = '';

  constructor(readonly target: LaunchTarget) {
    super();
    mkdirSync(LOG_DIR, { recursive: true });
    this.logFile = join(LOG_DIR, `${target.project}-${target.profile}.log`.replace(/[^\w.-]+/g, '_'));
  }

  get label() { return `${this.target.project} › ${this.target.profile}`; }
  get lastLine() { return this.lines[this.lines.length - 1] ?? ''; }
  get alive() { return this.status === 'building' || this.status === 'running' || this.status === 'stopping'; }

  start() {
    this.status = 'building';
    this.listening = [];
    this.exitCode = null;
    this.startedAt = Date.now();
    this.log?.end();
    this.log = createWriteStream(this.logFile, { flags: 'w' });
    this.push(`$ dotnet run --project ${this.target.csproj} --launch-profile "${this.target.profile}"`);
    const child = spawn('dotnet', ['run', '--project', this.target.csproj, '--launch-profile', this.target.profile], {
      cwd: dirname(this.target.csproj),
      env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
      // Own process group on Unix so stop() can kill the app spawned by `dotnet run` too.
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    this.child = child;
    child.stdout?.on('data', d => this.onData(d));
    child.stderr?.on('data', d => this.onData(d));
    child.on('error', err => { this.push(`✕ ${err.message}`); this.status = 'failed'; this.emit('change'); });
    child.on('exit', code => {
      if (this.partial) this.push(this.partial), (this.partial = '');
      this.exitCode = code;
      this.status = this.status === 'stopping' || code === 0 ? 'stopped' : 'failed';
      this.push(this.status === 'stopped' ? '■ arrêté' : `✕ terminé avec le code ${code}`);
      this.log?.end();
      this.child = undefined;
      this.emit('change');
      this.emit('exit', this);
    });
    this.emit('change');
  }

  private onData(chunk: Buffer) {
    const text = this.partial + chunk.toString('utf8');
    const parts = text.split(/\r?\n/);
    this.partial = parts.pop() ?? '';
    for (const raw of parts) {
      const line = stripAnsi(raw);
      this.push(line);
      // ASP.NET Core: "Now listening on: https://localhost:7116"
      const m = /Now listening on:\s*(\S+)/.exec(line);
      if (m) { this.listening.push(m[1]); this.status = 'running'; }
      // Any app output after the build means it is up (workers, consoles).
      else if (this.status === 'building' && /Application started|Hosting environment|^info:|Worker|démarré/i.test(line)) this.status = 'running';
      if (/error [A-Z]+\d+:|Build FAILED|La build a échoué/.test(line)) this.status = 'failed';
    }
    this.emit('change');
  }

  private push(line: string) {
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    this.log?.write(line + '\n');
  }

  /** Stops `dotnet run` AND the app it started (otherwise the port stays taken). */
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
        setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ } }, 5000).unref();
      }
    });
  }

  async restart() { await this.stop(); this.lines = []; this.start(); }
}

/** All runs, across sessions. */
export class RunManager extends EventEmitter {
  runs: Run[] = [];

  find(t: LaunchTarget) { return this.runs.find(r => r.target.id === t.id); }

  /** Starts a target, or restarts it if it is already in the list. */
  launch(t: LaunchTarget) {
    const existing = this.find(t);
    if (existing) { void existing.restart(); return existing; }
    const run = new Run(t);
    run.on('change', () => this.emit('change'));
    this.runs.push(run);
    run.start();
    this.emit('change');
    return run;
  }

  remove(run: Run) {
    if (run.alive) return;
    this.runs = this.runs.filter(r => r !== run);
    this.emit('change');
  }

  stopAll() { return Promise.all(this.runs.map(r => r.stop())); }
}
