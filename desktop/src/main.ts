/**
 * Michel Code — main process (desktop app around the real Claude Code).
 *
 * Each tab runs the real Claude Code (`claude`) in a pseudo-terminal, shown
 * with xterm.js in the window. Nothing in Claude Code is modified: the app
 * learns what happens through Claude Code's own extension points, a status
 * line and hooks declared with `--settings`, which call ccp-bridge.cjs, which
 * posts to the small local server below.
 */
import { app, BrowserWindow, ipcMain, shell, dialog, clipboard } from 'electron';
import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pty from 'node-pty';
import { listSessions, deleteSession, getSessionInfo, renameSession } from '@anthropic-ai/claude-agent-sdk';
import { loadConfig, discoverRepos, expand } from '../../src/core/config.js';
import { readGit, type GitInfo } from '../../src/core/git.js';
import { Runner, terminalCommand } from './runs.js';
import { reposStatus } from './repos.js';

const here = dirname(fileURLToPath(import.meta.url));

// ───────────────────────── model ─────────────────────────

export type TabState = 'starting' | 'working' | 'input' | 'idle' | 'exited';
type Tool = { id: string; name: string; summary: string; status: 'running' | 'ok' | 'error'; at: number };
type ToolDetail = { name: string; input: Record<string, any>; output?: string; error?: string };
type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string };

type Tab = {
  id: string;
  cwd: string;
  title: string;
  sessionId?: string;
  /** Profile the session was opened from. */
  profile?: string;
  createdAt: number;
  state: TabState;
  summary: string;
  tools: Tool[];
  files: Record<string, number>;
  todos: Todo[];
  status?: Record<string, any>;   // last status line JSON from Claude Code
  git?: GitInfo | null;
  mode: 'new' | 'resume' | 'attach';
  pendingPrompt?: string;
  bracketedPaste?: boolean;       // the program asked for bracketed paste (ESC[?2004h)
  exitCode?: number;
  pty?: pty.IPty;
  /** Full input and output of each tool, for the detail view (not sent with every state update). */
  details?: Map<string, ToolDetail>;
};

const tabs: Tab[] = [];
let activeTab: string | undefined;
let existing: Awaited<ReturnType<typeof listSessions>> = [];
let win: BrowserWindow | null = null;
let seq = 0;
const cfg = loadConfig();
/** Profiles (Pro, Perso…): each one its own project folders. No profile in the config → one unnamed profile. */
type ProfileInfo = { name: string; repos: { name: string; path: string }[]; roots: string[] };
function loadProfiles(): ProfileInfo[] {
  const entries = Object.entries(cfg.profiles ?? {});
  if (!entries.length) return [{ name: '', repos: discoverRepos(cfg), roots: cfg.repoRoots.map(expand) }];
  const list = entries.map(([name, p]) => ({
    name,
    repos: discoverRepos({ ...cfg, repos: p.repos ?? [], repoRoots: p.repoRoots ?? [] }),
    roots: (p.repoRoots ?? []).map(expand),
  }));
  const first = list.findIndex(p => p.name === cfg.defaultProfile);
  if (first > 0) list.unshift(...list.splice(first, 1)); // the default profile first: it also gets sessions of other folders
  return list;
}
const profiles = loadProfiles();

// RUNNER: .NET launch profiles and npm scripts of the projects, with their logs.
const runner = new Runner();
runner.on('change', () => changed());

// ───────────────────────── bridge (status line + hooks) ─────────────────────────

const token = randomBytes(16).toString('hex');
let port = 0;
// Dev keeps its own bridge and settings: the installed app's live sessions call these files.
const dataDir = join(tmpdir(), app.isPackaged ? 'michel-code' : 'michel-code-dev');
mkdirSync(dataDir, { recursive: true });
// Claude Code runs hooks through a shell (Git Bash on Windows): forward slashes are safest.
const bridgePath = join(dataDir, 'ccp-bridge.cjs');
copyFileSync(join(here, 'ccp-bridge.cjs'), bridgePath);
const bridgeCmd = (kind: string) => `node "${bridgePath.replace(/\\/g, '/')}" ${kind}`;

/** The user's own status line, kept: the bridge prints its output. */
function userStatusLine(): { command?: string; padding?: number } {
  try {
    const s = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8'));
    return s.statusLine?.type === 'command' ? { command: s.statusLine.command, padding: s.statusLine.padding } : {};
  } catch { return {}; }
}
// The app's status bar replaces the terminal's one; `"terminalStatusLine": true` in the config keeps both.
const keepTerminalStatus = cfg.terminalStatusLine === true;
const origStatus = keepTerminalStatus ? userStatusLine() : {};

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd'];
const bridgeSettings = {
  statusLine: { type: 'command', command: bridgeCmd('statusline'), ...(origStatus.padding != null ? { padding: origStatus.padding } : {}) },
  // Observers only: async, no output, always exit 0 (see ccp-bridge.cjs). They add to the user's hooks.
  hooks: Object.fromEntries(HOOK_EVENTS.map(e => [e, [{ hooks: [{ type: 'command', command: bridgeCmd('hook'), async: true, timeout: 5 }] }]])),
};
// Claude Code's agent view would take over a tab (← on an empty prompt backgrounds the session).
// `disableAgentView` is the official switch; it only applies to the sessions Michel Code starts.
// Not for `claude attach` (joining a session that already runs in the background).
const blockAgentView = cfg.blockAgentView !== false;
const settingsPath = join(dataDir, 'settings.json');
const attachSettingsPath = join(dataDir, 'settings-attach.json');
writeFileSync(settingsPath, JSON.stringify({ ...bridgeSettings, ...(blockAgentView ? { disableAgentView: true } : {}) }, null, 2));
writeFileSync(attachSettingsPath, JSON.stringify(bridgeSettings, null, 2));

// ── tool details: kept short (the hooks can send whole files) ──
const clipText = (t: string, max = 12000, lines = 300) => {
  let out = t.length > max ? t.slice(0, max) + `\n… (${t.length - max} caractères de plus)` : t;
  const ls = out.split('\n');
  if (ls.length > lines) out = ls.slice(0, lines).join('\n') + `\n… (${ls.length - lines} lignes de plus)`;
  return out;
};
function clip(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.length > 6000 ? v.slice(0, 6000) + ` … (${v.length - 6000} caractères de plus)` : v;
  if (Array.isArray(v)) return depth > 4 ? '[…]' : v.slice(0, 50).map(x => clip(x, depth + 1));
  if (v && typeof v === 'object') return depth > 4 ? '{…}' : Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, clip(x, depth + 1)]));
  return v;
}
/** What a tool returned, as text (Bash output, file read, matches…). */
function responseText(r: any): string {
  if (r == null) return '';
  if (typeof r === 'string') return r;
  if (r.stdout !== undefined || r.stderr !== undefined) return [r.stdout, r.stderr].filter(Boolean).join('\n');
  if (typeof r.file?.content === 'string') return r.file.content;
  if (typeof r.content === 'string') return r.content;
  if (Array.isArray(r.content)) return r.content.map((c: any) => (typeof c === 'string' ? c : c?.text ?? '')).join('\n');
  if (Array.isArray(r.filenames)) return r.filenames.join('\n');
  if (Array.isArray(r)) return r.map(x => (typeof x === 'string' ? x : x?.text ?? JSON.stringify(x))).join('\n');
  try { return JSON.stringify(r, null, 2); } catch { return String(r); }
}

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
function summarize(name: string, input: Record<string, any> = {}): string {
  const s = (k: string) => (typeof input[k] === 'string' ? input[k] as string : '');
  switch (name) {
    case 'Bash': return s('command').split('\n')[0];
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return s('file_path') || s('notebook_path');
    case 'Glob': case 'Grep': return s('pattern') + (s('path') ? ` in ${s('path')}` : '');
    case 'WebFetch': return s('url');
    case 'WebSearch': return s('query');
    case 'Task': case 'Agent': return s('description');
    case 'TodoWrite': return `${(input.todos as unknown[] | undefined)?.length ?? 0} tâches`;
    default: return JSON.stringify(input).slice(0, 120);
  }
}
const firstLine = (t: string) => (t ?? '').replace(/[*`#>_]/g, '').split('\n').map(l => l.trim()).find(Boolean) ?? '';

function onEvent(tabId: string | undefined, kind: string, d: Record<string, any> | null) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab || !d) return;
  if (kind === 'statusline') {
    tab.status = d;
    tab.sessionId ??= d.session_id;
    if (d.session_name && tab.mode !== 'new') tab.title = d.session_name;
    else if (d.session_name && tab.title.startsWith('Nouvelle session')) tab.title = d.session_name;
    return changed();
  }
  if (d.session_id) tab.sessionId = d.session_id;
  switch (d.hook_event_name) {
    case 'SessionStart':
      if (tab.state === 'starting') tab.state = 'idle';
      if (tab.pendingPrompt) sendPrompt(tab);
      break;
    case 'UserPromptSubmit':
      tab.state = 'working';
      if (d.prompt) { tab.summary = firstLine(d.prompt); if (tab.title.startsWith('Nouvelle session')) tab.title = firstLine(d.prompt).split(' ').slice(0, 6).join(' '); }
      break;
    case 'PreToolUse': {
      tab.state = 'working';
      const name = d.tool_name as string;
      const input = (d.tool_input ?? {}) as Record<string, any>;
      const toolId = d.tool_use_id ?? `${Date.now()}`;
      tab.tools.push({ id: toolId, name, summary: summarize(name, input), status: 'running', at: Date.now() });
      (tab.details ??= new Map()).set(toolId, { name, input: clip(input) as Record<string, any> });
      if (tab.details.size > 200) tab.details.delete(tab.details.keys().next().value!);
      if (tab.tools.length > 200) tab.tools.splice(0, tab.tools.length - 200);
      tab.summary = `${name} ${summarize(name, input)}`;
      if (name === 'TodoWrite' && Array.isArray(input.todos)) tab.todos = input.todos;
      if (FILE_TOOLS.has(name)) { const f = String(input.file_path ?? input.notebook_path ?? ''); if (f) tab.files[f] = (tab.files[f] ?? 0) + 1; }
      break;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const t = [...tab.tools].reverse().find(x => x.id === d.tool_use_id) ?? [...tab.tools].reverse().find(x => x.status === 'running' && x.name === d.tool_name);
      if (t) {
        t.status = d.hook_event_name === 'PostToolUseFailure' ? 'error' : 'ok';
        const det = tab.details?.get(t.id);
        if (det) {
          if (d.hook_event_name === 'PostToolUseFailure') det.error = clipText(typeof d.error === 'string' ? d.error : responseText(d.error ?? d.tool_response));
          else det.output = clipText(responseText(d.tool_response));
        }
      }
      if (tab.state === 'input') tab.state = 'working'; // the permission was answered
      break;
    }
    case 'PermissionRequest':
      tab.state = 'input';
      tab.summary = `Autoriser ${d.tool_name} : ${summarize(d.tool_name, d.tool_input)}`;
      break;
    case 'Notification':
      if (d.notification_type === 'permission_prompt' || d.notification_type === 'elicitation_dialog') {
        // Keep the precise "Autoriser Bash : npm test" from PermissionRequest over the generic message.
        if (tab.state !== 'input' && d.message) tab.summary = d.message;
        tab.state = 'input';
      }
      break;
    case 'Stop': {
      const last = String(d.last_assistant_message ?? '');
      const lines = last.trim().split('\n').map(l => l.replace(/[*`#>_]/g, '').trim()).filter(Boolean);
      const q = lines[lines.length - 1];
      tab.state = q?.endsWith('?') ? 'input' : 'idle';
      tab.summary = q?.endsWith('?') ? q : firstLine(last) || tab.summary;
      for (const t of tab.tools) if (t.status === 'running') t.status = 'ok';
      break;
    }
    case 'SessionEnd':
      break; // the process exit (onExit) is the source of truth
  }
  changed();
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise(res => { let b = ''; req.on('data', c => { b += c; if (b.length > 5e6) req.destroy(); }); req.on('end', () => res(b)); });
}
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/event' || req.headers['x-ccp-token'] !== token) { res.statusCode = 403; return res.end(); }
  try { const m = JSON.parse(await readBody(req)); onEvent(m.tab, m.kind, m.data); } catch { /* ignore */ }
  res.end('ok');
});

// ───────────────────────── terminals ─────────────────────────

/** How to start `claude` on this machine (on Windows: the .exe, or the npm .cmd through cmd.exe). */
function claudeCommand(args: string[]): [string, string[]] {
  if (process.platform !== 'win32') return ['claude', args];
  try {
    const found = execFileSync('where.exe', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const exe = found.find(f => f.toLowerCase().endsWith('.exe'));
    if (exe) return [exe, args];
    const cmd = found.find(f => /\.(cmd|bat)$/i.test(f));
    if (cmd) return ['cmd.exe', ['/d', '/s', '/c', cmd, ...args]];
  } catch { /* not on PATH */ }
  return ['claude.exe', args];
}

function spawnIn(tab: Tab, args: string[], size = { cols: 100, rows: 30 }) {
  const [file, argv] = claudeCommand(['--settings', args[0] === 'attach' ? attachSettingsPath : settingsPath, ...args]);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    TERM: 'xterm-256color', COLORTERM: 'truecolor',
    CCP_PORT: String(port), CCP_TOKEN: token, CCP_TAB: tab.id, CCP_ORIG_STATUSLINE: origStatus.command ?? '',
  };
  let p: pty.IPty;
  try {
    p = pty.spawn(file, argv, { name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd: existsSync(tab.cwd) ? tab.cwd : homedir(), env });
  } catch (e) {
    send('pty-data', tab.id, `\r\n\x1b[31mImpossible de lancer claude : ${(e as Error).message}\x1b[0m\r\n`);
    tab.state = 'exited';
    return changed();
  }
  tab.pty = p;
  let tail = '';
  p.onData(data => {
    if (tab.pty !== p) return;
    send('pty-data', tab.id, data);
    if (data.includes('\x1b[?2004h')) tab.bracketedPaste = true;
    if (data.includes('\x1b[?2004l')) tab.bracketedPaste = false;
    // A session already running in the background can't be resumed here: attach to it instead.
    tail = (tail + data).slice(-4000);
    const bg = tab.mode === 'resume' && /running in the background \(([0-9a-f]{6,})\)/.exec(tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
    if (bg) {
      tab.mode = 'attach';
      send('pty-data', tab.id, `\r\n\x1b[33m→ Session en arrière-plan : claude attach ${bg[1]}\x1b[0m\r\n`);
      try { p.kill(); } catch { /* gone */ }
      spawnIn(tab, ['attach', bg[1]], { cols: p.cols, rows: p.rows });
    }
  });
  p.onExit(({ exitCode }) => {
    if (tab.pty !== p) return;
    tab.pty = undefined;
    tab.exitCode = exitCode;
    tab.state = 'exited';
    send('pty-data', tab.id, `\r\n\x1b[90m— claude s'est arrêté (code ${exitCode}) · Entrée pour relancer —\x1b[0m\r\n`);
    changed();
  });
  changed();
}

/** A new session's first prompt is pasted once Claude Code is ready (SessionStart, or after a delay). */
function sendPrompt(tab: Tab) {
  const prompt = tab.pendingPrompt;
  if (!prompt || !tab.pty) return;
  tab.pendingPrompt = undefined;
  setTimeout(() => {
    // Like a terminal paste: bracketed if the program enabled it, otherwise one line.
    tab.pty?.write(tab.bracketedPaste ? `\x1b[200~${prompt}\x1b[201~` : prompt.replace(/\s*\n\s*/g, ' '));
    setTimeout(() => tab.pty?.write('\r'), 150);
  }, 400);
}

function newTab(cwd: string, opts: { title?: string; resume?: string; prompt?: string; createdAt?: number; profile?: string } = {}) {
  const tab: Tab = {
    id: `t${++seq}`, cwd, title: opts.title ?? 'Nouvelle session', createdAt: opts.createdAt ?? Date.now(),
    state: 'starting', summary: '', tools: [], files: {}, todos: [], mode: opts.resume ? 'resume' : 'new',
    sessionId: opts.resume, pendingPrompt: opts.prompt, profile: opts.profile,
  };
  tabs.push(tab);
  activeTab = tab.id;
  changed(true);
  spawnIn(tab, opts.resume ? ['--resume', opts.resume] : []);
  if (opts.prompt) setTimeout(() => sendPrompt(tab), 6000); // fallback if SessionStart never comes
  void refreshGit(tab);
  return tab;
}

// ───────────────────────── renderer sync ─────────────────────────

function send(channel: string, ...args: unknown[]) { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); }

function snapshot() {
  const open = new Set(tabs.map(t => t.sessionId).filter(Boolean));
  return {
    active: activeTab,
    tabs: tabs.map(({ pty: _p, pendingPrompt: _q, details: _d, ...t }) => ({ ...t, tools: t.tools.slice(-30) })),
    existing: existing.filter(e => !open.has(e.sessionId)).map(e => ({
      sessionId: e.sessionId, title: e.customTitle || e.summary || e.firstPrompt || e.sessionId,
      summary: e.firstPrompt ?? '', cwd: e.cwd!, lastModified: e.lastModified, createdAt: e.createdAt ?? e.lastModified, branch: e.gitBranch,
    })),
    repos: profiles[0].repos,
    profiles,
    runs: runner.runs.map(r => ({
      id: r.target.id, root: r.target.root, kind: r.target.kind, project: r.target.project, profile: r.target.profile,
      status: r.status, urls: r.urls, tail: r.lines.slice(-3), startedAt: r.startedAt, exitCode: r.exitCode,
    })),
    groupBy: cfg.agentsGroupBy ?? 'project', // by project unless the config says otherwise
    blockedKeys: cfg.blockedKeys ?? ['ctrl+z'],
  };
}
let pending: NodeJS.Timeout | undefined;
function changed(now = false) {
  saveOpen();
  if (now) { clearTimeout(pending); pending = undefined; return send('state', snapshot()); }
  if (!pending) pending = setTimeout(() => { pending = undefined; send('state', snapshot()); }, 80);
}

// ── open sessions, reopened at the next launch ──
// Written as tabs open, close or get renamed (not at quit: a crash keeps the list too).
type SavedTab = { sessionId: string; cwd: string; title: string; profile?: string; createdAt: number };
const openFile = () => join(app.getPath('userData'), 'open-sessions.json');
const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
let restored = false;   // nothing is written before the saved list is read back
let savedJson = '';
function saveOpen() {
  if (!restored) return;
  const list: SavedTab[] = tabs.filter(t => isUuid(t.sessionId))
    .map(t => ({ sessionId: t.sessionId!, cwd: t.cwd, title: t.title, profile: t.profile, createdAt: t.createdAt }));
  const json = JSON.stringify({ active: tabs.find(t => t.id === activeTab)?.sessionId, tabs: list });
  if (json === savedJson) return;
  savedJson = json;
  try { writeFileSync(openFile(), json); } catch { /* read-only profile: no restore next time */ }
}
/** Resumes the sessions that were open when Michel Code last closed. */
async function restoreOpen() {
  let saved: { active?: string; tabs?: SavedTab[] } = {};
  try { saved = JSON.parse(readFileSync(openFile(), 'utf8')); } catch { /* first launch */ }
  const list = Array.isArray(saved.tabs) ? saved.tabs : [];
  // Read in parallel, opened in the saved order.
  const infos = await Promise.all(list.map(s => (isUuid(s?.sessionId) && typeof s.cwd === 'string' && existsSync(s.cwd)
    ? getSessionInfo(s.sessionId, { dir: s.cwd }).catch(() => undefined) : Promise.resolve(undefined))));
  list.forEach((s, i) => {
    const info = infos[i];
    // No transcript: a session where nothing was sent yet, or deleted since.
    if (!info || tabs.some(t => t.sessionId === s.sessionId)) return;
    newTab(s.cwd, {
      resume: s.sessionId, title: info.customTitle || s.title || info.summary || info.firstPrompt,
      createdAt: typeof s.createdAt === 'number' ? s.createdAt : info.createdAt ?? info.lastModified,
      profile: typeof s.profile === 'string' ? s.profile : undefined,
    });
  });
  const active = tabs.find(t => t.sessionId === saved.active);
  if (active) activeTab = active.id;
  restored = true;
  changed(true);
}

async function refreshExisting() {
  try {
    // includeProgrammatic: false → only sessions started by a person (terminal /resume shows the same),
    // not those created by tools through the SDK ("Below is a conversation log…").
    existing = (await listSessions({ limit: Math.max(30, cfg.recentSessions * 4), includeProgrammatic: false }))
      .filter(e => !e.archived && e.cwd && existsSync(e.cwd))
      .sort((a, b) => b.lastModified - a.lastModified);
  } catch { existing = []; }
  changed();
}
async function refreshGit(tab?: Tab) {
  const t = tab ?? tabs.find(x => x.id === activeTab);
  if (!t) return;
  t.git = await readGit(t.cwd);
  changed();
}

// ───────────────────────── IPC ─────────────────────────

ipcMain.handle('init', () => snapshot());
ipcMain.on('pty-input', (_e, id: string, data: string) => {
  const tab = tabs.find(t => t.id === id);
  if (!tab) return;
  if (!tab.pty && tab.state === 'exited' && data === '\r') { // Enter on a stopped tab: start again
    tab.state = 'starting';
    return spawnIn(tab, tab.sessionId ? ['--resume', tab.sessionId] : []);
  }
  tab.pty?.write(data);
});
ipcMain.on('pty-resize', (_e, id: string, cols: number, rows: number) => {
  const p = tabs.find(t => t.id === id)?.pty;
  if (p && cols > 10 && rows > 3) try { p.resize(cols, rows); } catch { /* exited */ }
});
ipcMain.on('set-active', (_e, id: string) => { activeTab = id; void refreshGit(); changed(); });
ipcMain.on('open-existing', (_e, sessionId: string, profile?: string) => {
  const open = tabs.find(t => t.sessionId === sessionId);
  if (open) { activeTab = open.id; return changed(true); }
  const e = existing.find(x => x.sessionId === sessionId);
  if (e) newTab(e.cwd!, { resume: sessionId, title: e.customTitle || e.summary || e.firstPrompt, createdAt: e.createdAt ?? e.lastModified, profile });
});
ipcMain.on('new-session', (_e, cwd: string, prompt?: string, profile?: string) => {
  newTab(cwd, { profile, prompt: prompt?.trim() || undefined, title: prompt?.trim() ? prompt.trim().split(/\s+/).slice(0, 6).join(' ') : undefined });
});
ipcMain.on('close-tab', (_e, id: string) => {
  const i = tabs.findIndex(t => t.id === id);
  if (i < 0) return;
  const [t] = tabs.splice(i, 1);
  try { t.pty?.kill(); } catch { /* gone */ }
  if (activeTab === id) activeTab = tabs[Math.min(i, tabs.length - 1)]?.id;
  void refreshExisting();
  changed(true);
});
/**
 * Deletes a session for good (its transcript in ~/.claude/projects), after
 * closing its tab and waiting for its `claude` to exit, so that nothing writes
 * the file again behind us.
 */
ipcMain.handle('delete-session', async (_e, o: { tabId?: string; sessionId?: string; cwd?: string }) => {
  const tab = tabs.find(t => (o.tabId && t.id === o.tabId) || (o.sessionId && t.sessionId === o.sessionId));
  const sessionId = o.sessionId ?? tab?.sessionId;
  const dir = o.cwd ?? tab?.cwd;
  if (tab) {
    const p = tab.pty;
    const exited = p ? new Promise<void>(r => { p.onExit(() => r()); setTimeout(r, 4000); }) : Promise.resolve();
    tab.pty = undefined;
    try { p?.kill(); } catch { /* gone */ }
    const i = tabs.indexOf(tab);
    tabs.splice(i, 1);
    if (activeTab === tab.id) activeTab = tabs[Math.min(i, tabs.length - 1)]?.id;
    changed(true);
    await exited;
  }
  if (!sessionId) return { ok: true, note: 'Session fermée (elle n’avait pas encore d’historique)' };
  try {
    await deleteSession(sessionId, dir ? { dir } : undefined).catch(err => (dir ? deleteSession(sessionId) : Promise.reject(err)));
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    if (/not found/i.test(msg) && tab) return { ok: true, note: 'Session fermée (aucun historique à supprimer)' };
    return { ok: false, error: msg };
  } finally {
    await refreshExisting();
    changed(true);
  }
  return { ok: true, note: 'Session supprimée' };
});
/**
 * The sessions running on this machine, as Claude Code lists them for scripts (`claude agents --json`).
 * Their `name` is the address other sessions send messages to (SendMessage / ListAgents).
 */
type LiveAgent = { sessionId?: string; name?: string; pid?: number; status?: string };
function liveAgents(): Promise<LiveAgent[]> {
  const [file, argv] = claudeCommand(['agents', '--json']);
  const env = { ...process.env };
  delete env.CLAUDECODE; delete env.CLAUDE_CODE_CHILD_SESSION; // not a child of one of our sessions
  return new Promise(res => execFile(file, argv, { timeout: 8000, windowsHide: true, maxBuffer: 4e6, env }, (_err, out) => {
    try { const a = JSON.parse(String(out)); res(Array.isArray(a) ? a : []); } catch { res([]); }
  }));
}

/** Details of a session for the info sheet: an open tab and/or its transcript. */
ipcMain.handle('session-info', async (_e, o: { tabId?: string; sessionId?: string }) => {
  const tab = tabs.find(t => (o.tabId && t.id === o.tabId) || (o.sessionId && t.sessionId === o.sessionId));
  const sessionId = o.sessionId ?? tab?.sessionId;
  const e = existing.find(x => x.sessionId === sessionId);
  const dir = tab?.cwd ?? e?.cwd;
  const [info, agents] = await Promise.all([
    sessionId ? getSessionInfo(sessionId, dir ? { dir } : undefined).catch(() => undefined) : Promise.resolve(undefined),
    sessionId ? liveAgents() : Promise.resolve([] as LiveAgent[]),
  ]);
  // Only a running session can be messaged. Its name must be unique (case aside) to be reached by name alone.
  const me = sessionId ? agents.find(a => a.sessionId === sessionId) : undefined;
  const same = me?.name ? agents.filter(a => a !== me && a.name?.toLowerCase() === me.name!.toLowerCase()).length : 0;
  const peer = { live: !!me, name: me?.name || undefined, shared: same };
  return {
    peer,
    title: tab?.title ?? (info?.customTitle || info?.summary || info?.firstPrompt || sessionId || ''),
    sessionId, cwd: dir ?? info?.cwd,
    branch: tab?.git?.branch ?? info?.gitBranch,
    createdAt: info?.createdAt ?? tab?.createdAt, lastModified: info?.lastModified,
    fileSize: info?.fileSize, firstPrompt: info?.firstPrompt, tag: info?.tag,
    state: tab?.state, model: tab?.status?.model?.display_name, transcript: tab?.status?.transcript_path,
  };
});

/**
 * Renames a session. A running `claude` keeps its own title and writes it back to the transcript,
 * so it is renamed with its /rename command; otherwise the SDK appends the title to the transcript.
 */
ipcMain.handle('rename-session', async (_e, o: { tabId?: string; sessionId?: string; cwd?: string }, title: string) => {
  const name = String(title ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!name) return { ok: false, error: 'Nom vide' };
  const tab = tabs.find(t => (o.tabId && t.id === o.tabId) || (o.sessionId && t.sessionId === o.sessionId));
  if (tab?.pty && tab.state !== 'exited') {
    if (tab.state === 'starting' || tab.state === 'input')
      return { ok: false, error: 'Claude attend une réponse dans cette session : réponds-lui, puis renomme.' };
    tab.pty.write(`/rename ${name}`);
    setTimeout(() => tab.pty?.write('\r'), 150);
    tab.title = name;
    changed(true);
    return { ok: true };
  }
  const sessionId = o.sessionId ?? tab?.sessionId;
  if (tab) { tab.title = name; changed(true); }
  if (!sessionId) return { ok: true };
  const dir = o.cwd ?? tab?.cwd;
  try {
    await renameSession(sessionId, name, dir ? { dir } : undefined).catch(err => (dir ? renameSession(sessionId, name) : Promise.reject(err)));
  } catch (err) {
    return { ok: false, error: (err as Error).message ?? String(err) };
  }
  await refreshExisting();
  return { ok: true };
});

ipcMain.handle('runner-targets', (_e, root: string, refresh?: boolean) => runner.list(root, refresh));
ipcMain.on('run-start', (_e, root: string, id: string) => { void runner.start(root, id); });
ipcMain.on('run-stop', (_e, id: string) => { void runner.find(id)?.stop(); });
ipcMain.on('run-remove', (_e, id: string) => runner.remove(id));
ipcMain.handle('run-log', (_e, id: string, n = 200) => runner.find(id)?.lines.slice(-n) ?? []);
/** The log in a separate Windows Terminal that follows it (PowerShell Get-Content -Wait). */
ipcMain.on('run-terminal', (_e, id: string) => {
  const run = runner.find(id);
  if (!run) return;
  const { file, args } = terminalCommand(run);
  if (process.env.CCP_TEST) { (globalThis as any).__lastTerminal = { file, args }; return; }
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => { // no Windows Terminal: a plain PowerShell window
    const ps = args[args.length - 1].replace(/\\;/g, ';');
    spawn('cmd.exe', ['/c', 'start', '""', 'powershell.exe', '-NoLogo', '-NoExit', '-Command', ps], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  });
  child.unref();
});
ipcMain.handle('tool-detail', (_e, tabId: string, toolId: string) => tabs.find(t => t.id === tabId)?.details?.get(toolId) ?? null);
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Projet de la nouvelle session', properties: ['openDirectory'] });
  return r.canceled ? undefined : r.filePaths[0];
});
ipcMain.on('set-group', (_e, g: 'state' | 'project') => { cfg.agentsGroupBy = g; changed(); });
// The "Dépôts" view: links, pipelines and open PRs of a profile's projects (see repos.ts).
// Answers at once with what is known; the update comes as a 'repos' message.
ipcMain.handle('repos-status', (_e, profile: string, force?: boolean) => {
  const p = profiles.find(x => x.name === profile) ?? profiles[0];
  return reposStatus(p.name, p.repos, !!force, s => send('repos', p.name, s));
});
ipcMain.on('open-external', (_e, url: string) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); });
// The clipboard is no longer reachable from the preload (Electron 45), so it goes through here.
ipcMain.handle('clipboard-read', async () => (await clipboard.readText()) ?? '');
ipcMain.handle('clipboard-write', async (_e, t: string) => { if (typeof t === 'string') await clipboard.writeText(t); });

// ───────────────────────── app ─────────────────────────

// The installed app (npm run package) and the dev build (launch.mjs, npm start) are two apps:
// own data, own single-instance lock, own taskbar icon.
const appName = app.isPackaged ? 'Michel Code' : 'Michel Code (dev)';
app.setName(appName);
if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), appName));
if (process.platform === 'win32') app.setAppUserModelId(appName); // taskbar grouping and notifications

// Run by package.mjs on the installed exe: Start menu entry with the same AppUserModelID,
// so pins (Start or taskbar) and the running window are one icon.
if (process.argv.includes('--write-shortcut')) {
  const lnk = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Michel Code.lnk');
  const ok = shell.writeShortcutLink(lnk, 'create', { target: process.execPath, appUserModelId: appName, icon: process.execPath, iconIndex: 0, description: 'Michel Code' });
  app.exit(ok ? 0 : 1);
}

// One Michel Code at a time: launching it again brings the window back.
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.whenReady().then(async () => {
  if (!firstInstance) return;
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => { port = (server.address() as { port: number }).port; r(); }));
  win = new BrowserWindow({
    width: 780, height: 1320, minWidth: 420, minHeight: 600,
    backgroundColor: '#32302f', title: 'Michel Code', autoHideMenuBar: true,
    // The header (#top) is the title bar: native buttons drawn over its right end.
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#32302f', symbolColor: '#d4be98', height: 32 },
    icon: join(here, process.platform === 'win32' ? 'michel-code.ico' : 'michel-code.png'),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  await win.loadFile(join(here, 'index.html'));
  await refreshExisting();
  await restoreOpen();
  setInterval(() => void refreshExisting(), 30_000);
  setInterval(() => void refreshGit(), 5_000);
  // `npm start -- <folder>` opens a new session in that folder.
  // Skip flags and the app's own path (`electron .` passes it as an argument).
  const appPath = resolve(app.getAppPath());
  const dir = process.argv.slice(1).filter(a => !a.startsWith('-') && resolve(a) !== appPath && existsSync(a) && statSync(a).isDirectory())[0];
  if (dir) newTab(dir);
});

// Test hook: lets the end-to-end tests drive the app.
if (process.env.CCP_TEST) (globalThis as any).__ccp = { tabs, newTab, snapshot, onEvent };

/** Nothing left behind: the claude processes and the runs (a dev server would keep its port). */
function cleanup() { for (const t of tabs) try { t.pty?.kill(); } catch { /* gone */ } runner.killAll(); }
app.on('window-all-closed', () => { cleanup(); app.quit(); });
app.on('will-quit', cleanup);
