/**
 * Michel Code — window. Sessions list (by state or by project), the
 * real Claude Code of the selected session in xterm.js, panels fed by the
 * bridge (status line + hooks), and a status bar in the terminal's format.
 */
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';

type TabState = 'starting' | 'working' | 'input' | 'idle' | 'exited';
type Tab = {
  id: string; cwd: string; title: string; sessionId?: string; profile?: string; createdAt: number; state: TabState; summary: string;
  tools: { id: string; name: string; summary: string; status: 'running' | 'ok' | 'error' }[];
  files: Record<string, number>; todos: { content: string; status: string; activeForm?: string }[];
  status?: any; git?: { branch: string; staged: number; modified: number; untracked: number } | null; exitCode?: number;
};
type Existing = { sessionId: string; title: string; summary: string; cwd: string; lastModified: number; createdAt: number; branch?: string };
type SessionInfo = {
  title: string; sessionId?: string; cwd?: string; branch?: string; createdAt?: number; lastModified?: number;
  fileSize?: number; firstPrompt?: string; tag?: string; state?: TabState; model?: string; transcript?: string;
  /** How other Claude sessions reach this one: its registered name, if it is running. */
  peer?: { live: boolean; name?: string; shared: number };
};
type Repo = { name: string; path: string };
/** The "Dépôts" view (Ctrl+Shift+G), as repos.ts in the main process builds it. */
type PrInfo = { id: number; title: string; url: string; author: string; draft: boolean; mine: boolean; review: boolean; source?: string; target?: string; created?: string };
type PipelineInfo = { name: string; status: 'ok' | 'warn' | 'failed' | 'running' | 'cancelled' | 'other'; branch?: string; at?: string; runUrl?: string; url?: string; note?: string };
type RepoInfo = {
  name: string; path: string; host: 'github' | 'azure' | 'gitlab' | 'other' | 'none';
  place?: string; webUrl?: string; prsUrl?: string; pipelinesUrl?: string; prs: PrInfo[]; pipelines: PipelineInfo[]; error?: string; prsMore?: boolean;
};
type ReposState = { repos: RepoInfo[]; at?: number; loading: boolean; errors: string[] };
type ToolDetail = { name: string; input: Record<string, any>; output?: string; error?: string };
type ProfileInfo = { name: string; repos: Repo[]; roots: string[] };
type RunTarget = { id: string; kind: 'dotnet' | 'npm'; root: string; project: string; profile: string; cwd: string; detail?: string; urls?: string };
type RunInfo = { id: string; root: string; kind: 'dotnet' | 'npm'; project: string; profile: string; status: 'building' | 'running' | 'stopping' | 'stopped' | 'failed'; urls: string[]; tail: string[]; startedAt: number; exitCode: number | null };
type State = { runs?: RunInfo[]; active?: string; tabs: Tab[]; existing: Existing[]; repos: Repo[]; groupBy: 'state' | 'project'; blockedKeys?: string[]; profiles?: ProfileInfo[] };

declare global {
  interface Window {
    ccp: {
      init(): Promise<State>; onState(cb: (s: State) => void): void; onData(cb: (id: string, d: string) => void): void;
      input(id: string, d: string): void; resize(id: string, c: number, r: number): void; setActive(id: string): void;
      openExisting(sid: string, profile?: string): void; newSession(cwd: string, prompt?: string, profile?: string): void; closeTab(id: string): void;
      setGroup(g: 'state' | 'project'): void; openExternal(url: string): void; readClipboard(): Promise<string>; writeClipboard(t: string): Promise<void>;
      deleteSession(o: { tabId?: string; sessionId?: string; cwd?: string }): Promise<{ ok: boolean; note?: string; error?: string }>;
      sessionInfo(o: { tabId?: string; sessionId?: string }): Promise<SessionInfo>;
      reposStatus(profile: string, force?: boolean): Promise<ReposState>; onRepos(cb: (profile: string, s: ReposState) => void): void;
      renameSession(o: { tabId?: string; sessionId?: string; cwd?: string }, title: string): Promise<{ ok: boolean; error?: string }>;
      pickFolder(): Promise<string | undefined>; setZoom(factor: number): void;
      toolDetail(tabId: string, toolId: string): Promise<ToolDetail | null>;
      runnerTargets(root: string, refresh?: boolean): Promise<RunTarget[]>; runStart(root: string, id: string): void; runStop(id: string): void;
      runRemove(id: string): void; runLog(id: string, n?: number): Promise<string[]>; runTerminal(id: string): void;
    };
  }
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}j`;
};
const SPIN = ['·', '✢', '*', '✶', '✻', '✽', '✻', '✶', '*', '✢'];
let tick = 0;

/** Everything the app knows (all profiles); `state` is the view of the current profile. */
let raw: State = { tabs: [], existing: [], repos: [], groupBy: 'state' };
let state: State = raw;

// ───────────────────────── profiles (Pro, Perso…) ─────────────────────────
// Each profile has its own project folders. The list, the counts and the new-task menu only show
// the current profile; sessions of the other profiles keep running in the background.
let profile = localStorage.getItem('mc.profile') ?? '';
const lastActiveOf = new Map<string, string>(); // last session shown in each profile
const profileList = () => raw.profiles ?? [];
const currentProfile = () => profileList().find(p => p.name === profile) ?? profileList()[0];
/** The profile whose folders contain this one (deepest match); other folders → the first (default) profile. */
function profileOfCwd(cwd: string): string {
  const c = norm(cwd);
  let best: { name: string; len: number } | undefined;
  for (const p of profileList()) for (const dir of [...p.repos.map(r => r.path), ...p.roots]) {
    const d = norm(dir);
    if ((c === d || c.startsWith(d + '/')) && (!best || d.length > best.len)) best = { name: p.name, len: d.length };
  }
  return best?.name ?? profileList()[0]?.name ?? '';
}
const tabProfile = (t: Tab) => t.profile ?? profileOfCwd(t.cwd);
function applyProfile() {
  const p = currentProfile();
  profile = p?.name ?? '';
  const tabs = raw.tabs.filter(t => tabProfile(t) === profile);
  const has = (id?: string) => !!id && tabs.some(t => t.id === id);
  const active = has(raw.active) ? raw.active : has(lastActiveOf.get(profile)) ? lastActiveOf.get(profile) : undefined;
  if (active) lastActiveOf.set(profile, active);
  state = { ...raw, tabs, existing: raw.existing.filter(e => profileOfCwd(e.cwd) === profile), repos: p?.repos ?? raw.repos, active };
  if (active && active !== raw.active) window.ccp.setActive(active); // the app follows (git, status)
}
function switchProfile(name?: string) {
  const names = profileList().map(p => p.name);
  if (names.length < 2) return;
  const next = name ?? names[(names.indexOf(profile) + 1) % names.length];
  if (next === profile) return;
  if (state.active) lastActiveOf.set(profile, state.active);
  profile = next;
  localStorage.setItem('mc.profile', profile);
  chosenProject = undefined; listSel = undefined; pendingDelete = undefined;
  applyProfile();
  render();
  notice(`Profil ${profile}`);
  if (reposOpen) { reposData = undefined; void loadRepos(false); }
}
function setGroupBy(g: 'state' | 'project') { state.groupBy = raw.groupBy = g; window.ccp.setGroup(g); }
let listCollapsed = false;
/** Full list (recent sessions, projects) open on top of an active session. */
let browsing = false;
const showFull = () => browsing || !state.active || !state.tabs.length;

// ── interface settings (Ctrl+, or the gear in the header): which zone each block goes to, what is shown,
// and named layouts to switch between (Ctrl+Shift+D) ──
const ZONES = ['left', 'top', 'bottom', 'right', 'hidden'] as const;
type Zone = typeof ZONES[number];
const BLOCKS = { list: 'Sessions', runner: 'RUNNER', todos: 'Tâches', tools: 'Outils et fichiers' } as const;
type Block = keyof typeof BLOCKS;
const SHOW = [
  ['brand', 'En-tête', 'Logo et nom'],
  ['counts', 'En-tête', 'Compteurs (attendent ta réponse, en cours, ouvertes)'],
  ['sum', 'Liste des sessions', 'Résumé'],
  ['age', 'Liste des sessions', 'Âge'],
  ['statusMain', 'Barre d’état', 'Modèle, dossier et branche'],
  ['statusUsage', 'Barre d’état', 'Contexte, usage et coût'],
] as const;
type ShowKey = typeof SHOW[number][0];
type Layout = Record<Zone, Block[]>;
/** What a saved layout holds: everything the settings sheet sets. */
type Arrangement = { layout: Layout; leftWidth: number; rightWidth: number; show: Record<ShowKey, boolean> };
type Preset = Arrangement & { name: string };
type Ui = Arrangement & { presets: Preset[]; current?: string };
const SIDE_W = 320;
const defaultLayout = (): Layout => ({ left: [], top: ['list', 'runner', 'todos'], bottom: ['tools'], right: [], hidden: [] });
const defaultShow = () => Object.fromEntries(SHOW.map(([k]) => [k, true])) as Record<ShowKey, boolean>;
const defaultUi = (): Ui => ({ layout: defaultLayout(), leftWidth: SIDE_W, rightWidth: SIDE_W, show: defaultShow(), presets: [] });
/** Every block exactly once, the session list never hidden (it is the way to open a session). */
function cleanLayout(l: Partial<Record<string, unknown>>): Layout {
  const out: Layout = { left: [], top: [], bottom: [], right: [], hidden: [] };
  const seen = new Set<Block>();
  for (const z of ZONES) for (const b of Array.isArray(l[z]) ? l[z] as unknown[] : [])
    if (typeof b === 'string' && b in BLOCKS && !seen.has(b as Block)) { seen.add(b as Block); out[z].push(b as Block); }
  for (const b of Object.keys(BLOCKS) as Block[]) if (!seen.has(b)) out[defaultLayout().bottom.includes(b) ? 'bottom' : 'top'].push(b);
  if (out.hidden.includes('list')) { out.hidden = out.hidden.filter(b => b !== 'list'); out.top.unshift('list'); }
  return out;
}
const width = (v: unknown) => (Number.isFinite(v) ? Math.max(180, Math.min(2000, v as number)) : SIDE_W);
function cleanShow(v: any) { const show = defaultShow(); for (const [k] of SHOW) if (typeof v?.[k] === 'boolean') show[k] = v[k]; return show; }
const copyArrangement = (a: Arrangement): Arrangement => ({ layout: cleanLayout(a.layout), leftWidth: a.leftWidth, rightWidth: a.rightWidth, show: { ...a.show } });
function loadUi(): Ui {
  const ui = defaultUi();
  try {
    const s = JSON.parse(localStorage.getItem('mc.ui') ?? '{}');
    if (s.layout && typeof s.layout === 'object') ui.layout = cleanLayout(s.layout);
    else { // settings of the previous version: a list position and on/off panels
      const l = defaultLayout();
      if (['left', 'right', 'bottom'].includes(s.listPos)) { l.top = l.top.filter(b => b !== 'list'); l[s.listPos as Zone].unshift('list'); }
      for (const b of ['runner', 'todos', 'tools'] as Block[]) if (s.show?.[b] === false) { for (const z of ZONES) l[z] = l[z].filter(x => x !== b); l.hidden.push(b); }
      ui.layout = l;
    }
    ui.leftWidth = width(s.leftWidth ?? (s.listPos === 'left' ? s.sideWidth : undefined));
    ui.rightWidth = width(s.rightWidth ?? (s.listPos === 'right' ? s.sideWidth : undefined));
    ui.show = cleanShow(s.show);
    if (Array.isArray(s.presets)) for (const p of s.presets) {
      const name = typeof p?.name === 'string' ? p.name.trim().slice(0, 40) : '';
      if (!name || ui.presets.some(x => x.name === name) || !p.layout || typeof p.layout !== 'object') continue;
      ui.presets.push({ name, layout: cleanLayout(p.layout), leftWidth: width(p.leftWidth), rightWidth: width(p.rightWidth), show: cleanShow(p.show) });
    }
    if (ui.presets.some(p => p.name === s.current)) ui.current = s.current;
  } catch { /* defaults */ }
  return ui;
}
let ui = loadUi();
const saveUi = () => { try { localStorage.setItem('mc.ui', JSON.stringify(ui)); } catch { /* not kept */ } };
const zoneOf = (b: Block) => ZONES.find(z => ui.layout[z].includes(b))!;

// ───────────────────────── terminals ─────────────────────────

const THEME = {
  background: '#32302f', foreground: '#d4be98', cursor: '#d4be98', cursorAccent: '#32302f', selectionBackground: '#5a524c',
  black: '#3c3836', red: '#ea6962', green: '#a9b665', yellow: '#d8a657', blue: '#7daea3', magenta: '#d3869b', cyan: '#89b482', white: '#d4be98',
  scrollbarSliderBackground: 'rgba(124, 111, 100, 0.45)', scrollbarSliderHoverBackground: 'rgba(124, 111, 100, 0.7)', scrollbarSliderActiveBackground: '#7c6f64',
  brightBlack: '#7c6f64', brightRed: '#ea6962', brightGreen: '#a9b665', brightYellow: '#d8a657', brightBlue: '#7daea3', brightMagenta: '#d3869b', brightCyan: '#89b482', brightWhite: '#ddc7a1',
};
type Term = { term: Terminal; fit: FitAddon; el: HTMLDivElement };
const terms = new Map<string, Term>();

/** Ctrl+, opens the interface settings (by the character: the comma is not on the same key everywhere). */
const isSettingsKey = (e: KeyboardEvent) => e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === ',';
function isAppShortcut(e: KeyboardEvent) {
  return zoomStep(e) !== undefined || isSettingsKey(e) || (e.key === 'F2' && !e.ctrlKey && !e.shiftKey && !e.altKey) || e.ctrlKey && e.shiftKey && ['ArrowUp', 'ArrowDown', 'KeyN', 'KeyW', 'KeyL', 'KeyP', 'KeyA', 'KeyO', 'KeyX', 'KeyT', 'KeyR', 'KeyD', 'KeyG'].includes(e.code) || (e.ctrlKey && e.code === 'Tab');
}

/** "ctrl+z", "alt+left", "ctrl+shift+b"… → does this key event match? */
const KEY_NAMES: Record<string, string> = { left: 'arrowleft', right: 'arrowright', up: 'arrowup', down: 'arrowdown', esc: 'escape', del: 'delete', space: ' ' };
function matchesKey(e: KeyboardEvent, spec: string) {
  const parts = spec.toLowerCase().split('+').map(p => p.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const want = { ctrl: parts.includes('ctrl'), shift: parts.includes('shift'), alt: parts.includes('alt'), meta: parts.includes('meta') };
  if (e.ctrlKey !== want.ctrl || e.shiftKey !== want.shift || e.altKey !== want.alt || e.metaKey !== want.meta) return false;
  const k = KEY_NAMES[key] ?? key;
  return e.key.toLowerCase() === k || e.code.toLowerCase() === k || e.code.toLowerCase() === `key${k}`;
}
// ── zoom: Ctrl+Shift++ / Ctrl+Shift+- (Ctrl+Shift+0: 100 %), remembered between launches ──
// The key's own character, whatever Shift does: on AZERTY, Ctrl+Shift+"-" gives "6" in e.key.
let layout: Map<string, string> | undefined;
(navigator as any).keyboard?.getLayoutMap?.().then((m: Map<string, string>) => { layout = m; }).catch(() => {});
/** +1, -1, 0 (reset) for a zoom shortcut, otherwise undefined. */
function zoomStep(e: KeyboardEvent): number | undefined {
  if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return undefined;
  const plain = layout?.get(e.code);
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd' || plain === '+' || plain === '=') return 1;
  if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract' || plain === '-') return -1;
  if (e.key === '0' || e.code === 'Numpad0' || e.code === 'Digit0') return 0;
  return undefined;
}
const ZOOMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.5, 1.7, 2, 2.5];
let zoom = Number(localStorage.getItem('mc.zoom')) || 1;
function applyZoom(step?: number) {
  if (step !== undefined) {
    const i = ZOOMS.findIndex(z => z >= zoom - 1e-9);
    zoom = step === 0 ? 1 : ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.length - 1 : i) + step))];
    localStorage.setItem('mc.zoom', String(zoom));
    notice(`Zoom ${Math.round(zoom * 100)} %`);
  }
  window.ccp.setZoom(zoom);
  setTimeout(fitActive, 50); // the terminal recomputes its rows and columns
}
let noticeTimer: number | undefined;
function notice(text: string) {
  const el = $('#notice');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => el.classList.add('hidden'), 2200);
}

function termFor(id: string): Term {
  let t = terms.get(id);
  if (t) return t;
  const el = document.createElement('div');
  el.className = 'term hidden';
  $('#terms').appendChild(el);
  const term = new Terminal({
    fontFamily: getComputedStyle(document.body).getPropertyValue('--mono'), fontSize: 14, lineHeight: 1.1,
    theme: THEME, cursorBlink: false, allowProposedApi: true, scrollback: 10000, macOptionIsMeta: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, url) => window.ccp.openExternal(url)));
  term.open(el);
  term.onData(d => window.ccp.input(id, d));
  // OSC 52 ("c;<base64>"): how Claude Code copies what you select with the mouse, and /copy. xterm.js ignores it
  // by default. Write only: a read request ("?") gets no answer, so a program can't see the clipboard.
  term.parser.registerOscHandler(52, data => {
    const b64 = data.slice(data.indexOf(';') + 1);
    if (!b64 || b64 === '?') return true;
    let text: string;
    try { text = new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))); } catch { return true; }
    window.ccp.writeClipboard(text).catch(() => notice('Copie impossible'));
    return true;
  });
  // Scrollbar: visible while the wheel turns, and while you are up in the history (see styles.css).
  let wheelTimer: number | undefined;
  const scrolledUp = () => el.classList.toggle('scrolled', term.buffer.active.viewportY < term.buffer.active.baseY);
  term.onScroll(scrolledUp);
  el.addEventListener('wheel', () => {
    el.classList.add('scrolling');
    clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(() => { el.classList.remove('scrolling'); scrolledUp(); }, 900);
  }, { passive: true, capture: true });
  term.attachCustomKeyEventHandler(e => {
    // Shift+Entrée: new line in the prompt instead of sending it. xterm.js sends a plain "\r" for it;
    // Claude Code takes ESC + "\r" as a new line (what /terminal-setup configures in other terminals).
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.type === 'keydown') { e.preventDefault(); window.ccp.input(id, '\x1b\r'); }
      return false;
    }
    if (e.type !== 'keydown') return true;
    if (isAppShortcut(e)) return false;
    // A deletion waiting for confirmation: Échap cancels it (and is not sent to Claude Code).
    if (e.key === 'Escape' && pendingDelete) { pendingDelete = undefined; render(); notice('Suppression annulée'); return false; }
    // Keys blocked in the config never reach Claude Code (default: ctrl+z).
    const blocked = (state.blockedKeys ?? []).find(k => matchesKey(e, k));
    if (blocked) { e.preventDefault(); notice(`${blocked} est bloqué dans Michel Code`); return false; }
    // Like Windows Terminal: Ctrl+C copies when text is selected, Ctrl+V pastes text.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyC' && term.hasSelection()) {
      e.preventDefault(); void window.ccp.writeClipboard(term.getSelection()); term.clearSelection(); return false;
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyV') {
      e.preventDefault();
      // Text is pasted here. Anything else (an image) is Claude Code's job: it reads the clipboard
      // itself on Alt+V under Windows, and says "no image in clipboard" when there is nothing.
      void window.ccp.readClipboard().then(txt => { if (txt) term.paste(txt); else window.ccp.input(id, '\x1bv'); }, () => window.ccp.input(id, '\x1bv'));
      return false;
    }
    return true;
  });
  t = { term, fit, el };
  terms.set(id, t);
  return t;
}

function showActive() {
  const id = state.active;
  $('#empty').classList.toggle('hidden', !!id);
  for (const [tid, t] of terms) t.el.classList.toggle('hidden', tid !== id);
  if (!id) return;
  const t = termFor(id);
  t.el.classList.remove('hidden');
  requestAnimationFrame(() => { fitActive(); t.term.focus(); });
}
function fitActive() {
  const id = state.active;
  const t = id && terms.get(id);
  if (!t || t.el.classList.contains('hidden')) return;
  try { t.fit.fit(); window.ccp.resize(id, t.term.cols, t.term.rows); } catch { /* not laid out yet */ }
}
new ResizeObserver(() => fitActive()).observe($('#terms'));
// Clicking into the terminal gives the keyboard back to it (closes the full list).
$('#terms').addEventListener('mousedown', () => { if (browsing && state.active) setBrowsing(false); if (toolsFocus) setToolsFocus(false); if (runnerFocus) setRunnerFocus(false); });

window.ccp.onData((id, data) => {
  if (!terms.has(id) && !raw.tabs.some(t => t.id === id)) return; // late output of a closed tab
  termFor(id).term.write(data);
});

// ───────────────────────── list ─────────────────────────

type Row =
  | { kind: 'tab'; tab: Tab }
  | { kind: 'existing'; e: Existing }
  | { kind: 'project'; repo: Repo }
  | { kind: 'more'; group: string; n: number };
type Group = { key: string; label: string; note?: string; rows: Row[] };

// Projects folded in the list (remembered between launches) and projects showing all their sessions.
const PER_PROJECT = 8;
const collapsed = new Set<string>(JSON.parse(localStorage.getItem('mc.collapsed') ?? '[]'));
const saveCollapsed = () => localStorage.setItem('mc.collapsed', JSON.stringify([...collapsed]));
const showAll = new Set<string>();
function toggleGroup(key: string, open?: boolean) {
  const fold = open === undefined ? !collapsed.has(key) : !open;
  if (fold) collapsed.add(key); else collapsed.delete(key);
  saveCollapsed();
  render();
}

/** The deepest known repo containing a folder (a sub-folder session goes under its repo). */
function projectOf(cwd: string): Repo {
  const c = norm(cwd);
  let best: Repo | undefined;
  for (const r of state.repos) { const p = norm(r.path); if ((c === p || c.startsWith(p + '/')) && (!best || p.length > norm(best.path).length)) best = r; }
  return best ?? { name: base(cwd), path: cwd };
}
const tabState = (t: Tab): 'input' | 'working' | 'done' => t.state === 'input' ? 'input' : (t.state === 'working' || t.state === 'starting') ? 'working' : 'done';
const STATE_WORD: Record<string, string> = { input: 'Attend ta réponse', working: 'En cours', starting: 'Démarrage', idle: 'Prête', exited: 'Arrêtée', asleep: 'Récente' };

function groups(): Group[] {
  const tabs = state.tabs;
  const recent = state.existing.slice(0, 12);
  if (state.groupBy === 'project') {
    const map = new Map<string, Omit<Group, 'key'> & { repo: Repo; latest: number }>();
    for (const r of state.repos) map.set(norm(r.path), { label: r.name, rows: [], repo: r, latest: 0 });
    const add = (cwd: string, row: Row, at: number) => {
      const repo = projectOf(cwd); const k = norm(repo.path);
      if (!map.has(k)) map.set(k, { label: repo.name, rows: [], repo, latest: 0 });
      const g = map.get(k)!; g.rows.push(row); g.latest = Math.max(g.latest, at);
    };
    for (const t of tabs) add(t.cwd, { kind: 'tab', tab: t }, Date.now());
    for (const e of state.existing) add(e.cwd, { kind: 'existing', e }, e.lastModified);
    const all = [...map.values()];
    const used = all.filter(g => g.rows.length).sort((a, b) => b.latest - a.latest).map(g => {
      const waiting = g.rows.filter(r => r.kind === 'tab' && r.tab.state === 'input').length;
      const key = norm(g.repo.path);
      const extra = showAll.has(key) ? 0 : Math.max(0, g.rows.length - PER_PROJECT);
      const rows: Row[] = extra ? [...g.rows.slice(0, PER_PROJECT), { kind: 'more', group: key, n: extra }] : g.rows;
      return { key, label: g.label, note: waiting ? `${waiting} attend${waiting > 1 ? 'ent' : ''} ta réponse` : undefined, rows };
    });
    const empty = all.filter(g => !g.rows.length).sort((a, b) => a.label.localeCompare(b.label));
    return empty.length ? [...used, { key: '#empty', label: 'Sans session', rows: empty.map(g => ({ kind: 'project' as const, repo: g.repo })) }] : used;
  }
  const by = (s: 'input' | 'working' | 'done') => tabs.filter(t => tabState(t) === s).sort((a, b) => b.createdAt - a.createdAt).map(tab => ({ kind: 'tab' as const, tab }));
  return [
    { key: '#input', label: 'Attend ta réponse', rows: by('input') },
    { key: '#working', label: 'En cours', rows: by('working') },
    { key: '#open', label: 'Ouvertes', rows: by('done') },
    { key: '#recent', label: 'Récentes', rows: recent.map(e => ({ kind: 'existing' as const, e })) },
  ].filter(g => g.rows.length);
}

function iconOf(t: Tab) {
  switch (t.state) {
    case 'input': return '✻';
    case 'working': return SPIN[tick % SPIN.length];
    case 'starting': return '◌';
    case 'idle': return '✻';
    case 'exited': return '∙';
  }
}

const ageOf = (t: number) => (ui.show.age ? ago(t) : '');
/** One open tab, as a list row (shared by the compact and the full list). */
function tabRow(t: Tab, showRepo: boolean) {
  const active = t.id === state.active;
  return `<div class="row${active ? ' active' : ''}" data-tab="${t.id}">
    <span class="sel">${active ? '❯' : ''}</span><span class="st-${t.state} ic" data-spin="${t.state === 'working' ? 1 : 0}">${iconOf(t)}</span>
    <span class="name">${esc(t.title)}</span>
    <span class="sum ${t.state === 'input' ? 'st-input' : ''}">${!ui.show.sum ? '' : `${showRepo ? `<span class="repo">${esc(projectOf(t.cwd).name)} · </span>` : `<span class="word st-${t.state}">${STATE_WORD[t.state]} ·</span>`}${esc(t.state === 'exited' ? `code ${t.exitCode ?? '?'}${t.summary ? ` · ${t.summary}` : ''}` : t.summary)}`}</span>
    <span class="age">${ageOf(t.createdAt)}</span><span class="x" data-close="${t.id}" title="Fermer (Ctrl+Shift+W)">×</span></div>`;
}

// ── deleting a session: Suppr (or the "supprimer" link) twice within 5 s ──
let pendingDelete: { key: string; at: number } | undefined;
const deleting = (key: string) => !!pendingDelete && pendingDelete.key === key && Date.now() - pendingDelete.at < 5000;
const CONFIRM = () => `<span class="warn">Supprimer définitivement ? ${showFull() ? 'Suppr' : 'Ctrl+Shift+X'} ou « confirmer » · Échap annule</span>`;
/** Wraps a row: hover link "supprimer", and the confirmation state. */
function deletable(html: string, key: string) {
  const confirm = deleting(key);
  const link = `<span class="del" data-del="${esc(key)}">${confirm ? 'confirmer' : 'supprimer'}</span>`;
  const info = confirm ? '' : `<span class="info" data-info="${esc(key)}" title="Détails et renommage (i)">détails</span>`;
  return html.replace('<div class="row', `<div class="row${confirm ? ' confirm' : ''}`)
    .replace(/<span class="sum[^"]*">[\s\S]*?<\/span>(?=\s*<span class="age">)/, m => (confirm ? `<span class="sum">${CONFIRM()}</span>` : m))
    .replace(/<\/div>\s*$/, `<span class="acts">${info}${link}</span></div>`);
}
async function requestDelete(key: string) {
  if (!deleting(key)) {
    pendingDelete = { key, at: Date.now() };
    render();
    setTimeout(() => { if (pendingDelete?.key === key && !deleting(key)) { pendingDelete = undefined; render(); } }, 5100);
    return;
  }
  pendingDelete = undefined;
  const kind = key.slice(0, 1), id = key.slice(2);
  const tab = kind === 't' ? state.tabs.find(t => t.id === id) : undefined;
  const e = kind === 's' ? state.existing.find(x => x.sessionId === id) : undefined;
  notice('Suppression…');
  const r = await window.ccp.deleteSession({ tabId: tab?.id, sessionId: tab?.sessionId ?? e?.sessionId, cwd: tab?.cwd ?? e?.cwd });
  notice(r.ok ? (r.note ?? 'Session supprimée') : `Suppression impossible : ${r.error}`);
}

/** Compact list (a session is open): the sessions running in this window, oldest first. */
const openTabs = () => [...state.tabs].sort((a, b) => a.createdAt - b.createdAt);

function renderList() {
  if (!showFull()) {
    // A session is open: only the sessions running in this window.
    const tabs = openTabs();
    $('#list').innerHTML = `<div class="group compact">Sessions ouvertes<span class="n">${tabs.length}</span>`
      + `<span class="link" data-action="newtask" title="Ctrl+Shift+N">+ Nouvelle tâche</span>`
      + `<span class="link" data-action="browse" title="Ctrl+Shift+A">Toutes les sessions ▸</span></div>`
      + tabs.map(t => (deleting(`t:${t.id}`) ? deletable(tabRow(t, true), `t:${t.id}`) : tabRow(t, true))).join('');
    return;
  }
  const showRepo = state.groupBy === 'state';
  const hint = '<span class="hint" title="↑↓ choisir · Entrée ouvrir · ←→ réduire/déplier · Suppr supprimer · Tab état/projet · Échap retour">↑↓ Entrée · ←→ réduire · Suppr · Tab' + (state.active ? ' · Échap' : '') + '</span>'
    + '<span class="link fold" data-action="fold">Tout réduire</span><span class="link fold" data-action="unfold">Tout déplier</span>';
  const back = state.active && state.tabs.length
    ? `<div class="group compact">Toutes les sessions${hint}<span class="link" data-action="back" title="Échap">◂ Retour à la session</span></div>`
    : `<div class="group compact">${hint}</div>`;
  const html = back + groups().map(g => {
    const folded = collapsed.has(g.key);
    const n = g.rows.reduce((a, r) => a + (r.kind === 'more' ? r.n : 1), 0);
    return `
    <div class="group head${folded ? ' folded' : ''}" data-group="${esc(g.key)}" title="${folded ? 'Déplier' : 'Réduire'} (← / →)"><span class="tw">${folded ? '▸' : '▾'}</span>${esc(g.label)}<span class="n">${n}</span>${g.note ? `<span class="note">${esc(g.note)}</span>` : ''}</div>
    ${folded ? '' : g.rows.map(r => {
      if (r.kind === 'tab') return deletable(tabRow(r.tab, showRepo), `t:${r.tab.id}`);
      if (r.kind === 'more') return `<div class="row more" data-more="${esc(r.group)}"><span class="sel"></span><span></span><span class="name">… ${r.n} autre${r.n > 1 ? 's' : ''} session${r.n > 1 ? 's' : ''}</span><span class="sum"></span><span></span><span></span></div>`;
      if (r.kind === 'existing') {
        const e = r.e;
        return deletable(`<div class="row asleep" data-session="${e.sessionId}" title="${esc(e.cwd)}">
          <span class="sel"></span><span class="st-asleep">∙</span><span class="name">${esc(e.title)}</span>
          <span class="sum">${!ui.show.sum ? '' : `${showRepo ? `<span class="repo">${esc(projectOf(e.cwd).name)} · </span>` : ''}${esc(e.summary)}`}</span>
          <span class="age">${ageOf(e.lastModified)}</span><span></span></div>`, `s:${e.sessionId}`);
      }
      return `<div class="row project" data-project="${esc(r.repo.path)}" title="${esc(r.repo.path)}">
        <span class="sel"></span><span class="st-new">+</span><span class="name">${esc(r.repo.name)}</span>
        <span class="sum">${ui.show.sum ? esc(r.repo.path) : ''}</span><span></span><span></span></div>`;
    }).join('')}`;
  }).join('');
  $('#list').innerHTML = html || '<div class="group" style="color:var(--dim);font-weight:normal">Aucune session. Écris une tâche ci-dessous.</div>';
  applyCursor();
}

$('#list').addEventListener('click', e => {
  const el = e.target as HTMLElement;
  const close = el.closest('[data-close]') as HTMLElement | null;
  if (close) { window.ccp.closeTab(close.dataset.close!); return; }
  const del = el.closest('[data-del]') as HTMLElement | null;
  if (del) { void requestDelete(del.dataset.del!); return; }
  const info = el.closest('[data-info]') as HTMLElement | null;
  if (info) { void openInfo(info.dataset.info!); return; }
  const action = (el.closest('[data-action]') as HTMLElement | null)?.dataset.action;
  if (action === 'fold' || action === 'unfold') return foldAll(action === 'fold');
  if (action === 'newtask') return openTask();
  if (action) return setBrowsing(action === 'browse');
  const row = el.closest('.row, .group.head') as HTMLElement | null;
  if (row) activateRow(row);
});

/** Open what a row stands for: an open tab, a recent session (resume) or a project (new session). */
function foldAll(fold: boolean) {
  for (const g of groups()) { if (fold) collapsed.add(g.key); else collapsed.delete(g.key); }
  saveCollapsed();
  render();
}

function activateRow(row: HTMLElement) {
  listSel = rowKey(row);
  if (row.dataset.group) return toggleGroup(row.dataset.group);              // group header: fold / unfold
  if (row.dataset.more) { showAll.add(row.dataset.more); return render(); } // the "other sessions" row
  browsing = false; // picking something closes the full list
  if (row.dataset.tab) select(row.dataset.tab);
  else if (row.dataset.session) window.ccp.openExisting(row.dataset.session, profile);
  else if (row.dataset.project) window.ccp.newSession(row.dataset.project, undefined, profile);
  render();
  showActive();
}

// ── keyboard cursor in the full list ──
let listSel: string | undefined;
const rowKey = (r: HTMLElement) => r.dataset.tab ? `t:${r.dataset.tab}` : r.dataset.session ? `s:${r.dataset.session}`
  : r.dataset.group ? `g:${r.dataset.group}` : r.dataset.more ? `m:${r.dataset.more}` : `p:${r.dataset.project}`;
/** Everything the cursor can stop on: group headers (to fold them) and rows. */
const listRows = () => [...document.querySelectorAll<HTMLElement>('#list .row, #list .group.head')];
/** The header of the group a row belongs to. */
function headerOf(el: HTMLElement): HTMLElement | undefined {
  for (let p = el.previousElementSibling as HTMLElement | null; p; p = p.previousElementSibling as HTMLElement | null)
    if (p.classList.contains('head')) return p;
  return undefined;
}
/** The full list owns the keyboard (unless the new-task field has the focus). */
const listHasKeys = () => showFull() && !listCollapsed && !['task', 'project'].includes(document.activeElement?.id ?? '');

function applyCursor(scroll = false) {
  if (!showFull()) return;
  const rows = listRows();
  if (!rows.some(r => rowKey(r) === listSel)) {
    const current = rows.find(r => r.dataset.tab && r.dataset.tab === state.active);
    const first = rows.find(r => r.classList.contains('row')) ?? rows[0];
    listSel = current ? rowKey(current) : first && rowKey(first);
  }
  for (const r of rows) r.classList.toggle('cursor', rowKey(r) === listSel);
  if (scroll) rows.find(r => rowKey(r) === listSel)?.scrollIntoView({ block: 'nearest' });
}
function moveCursor(d: number) {
  const rows = listRows();
  if (!rows.length) return;
  const i = Math.max(0, rows.findIndex(r => rowKey(r) === listSel));
  listSel = rowKey(rows[Math.max(0, Math.min(rows.length - 1, i + d))]);
  applyCursor(true);
}

function setBrowsing(on: boolean) {
  browsing = on;
  if (on) { toolsFocus = false; toolOpen = undefined; }
  if (on) {
    for (const t of terms.values()) t.term.blur(); // keys now go to the list
    (document.activeElement as HTMLElement | null)?.blur();
    listSel = undefined; // start on the current session
  }
  render();
  requestAnimationFrame(fitActive);
  if (on) applyCursor(true); else showActive();
}

function select(id: string) { state.active = id; lastActiveOf.set(profile, id); window.ccp.setActive(id); render(); }

// ───────────────────────── header, panels, status bar ─────────────────────────

function renderHeader() {
  const c = { input: 0, working: 0, done: 0 };
  for (const t of state.tabs) c[tabState(t)]++;
  $('#counts').innerHTML = `<span class="c-input">${c.input} attendent ta réponse</span><span class="c-working">${c.working} en cours</span><span class="c-done">${c.done} ouvertes</span>`;
  document.querySelectorAll<HTMLButtonElement>('#views [data-group]').forEach(b => {
    b.classList.toggle('on', b.dataset.group === state.groupBy);
    b.classList.toggle('hidden', !showFull()); // by state / by project: only in the full list
  });
  $('#toggle-list').textContent = listCollapsed ? '▸' : '▾';
  // Profile selector (hidden without profiles). A badge counts the other profiles' sessions waiting for you.
  const ps = profileList();
  const el = $('#profiles');
  el.classList.toggle('hidden', ps.length < 2);
  if (ps.length >= 2) el.innerHTML = ps.map(p => {
    const waiting = p.name === profile ? 0 : raw.tabs.filter(t => tabProfile(t) === p.name && t.state === 'input').length;
    return `<button data-profile="${esc(p.name)}" class="${p.name === profile ? 'on' : ''}" title="Profil ${esc(p.name)} (Ctrl+Shift+O)">${esc(p.name)}${waiting ? `<span class="badge">${waiting}</span>` : ''}</button>`;
  }).join('');
  const all = raw.tabs.filter(t => t.state === 'input').length;
  document.title = all ? `${all} attendent ta réponse · Michel Code` : 'Michel Code';
}
document.querySelectorAll<HTMLButtonElement>('#views [data-group]').forEach(b => b.addEventListener('click', () => {
  setGroupBy(b.dataset.group as 'state' | 'project'); render();
}));
$('#toggle-list').addEventListener('click', () => toggleList());
$('#profiles').addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-profile]');
  if (b) switchProfile(b.dataset.profile);
});
function toggleList() {
  listCollapsed = !listCollapsed;
  $('#list').classList.toggle('collapsed', listCollapsed);
  renderHeader(); requestAnimationFrame(fitActive);
}

const activeTab = () => state.tabs.find(t => t.id === state.active);

function renderPanels() {
  const t = activeTab();
  const todos = $('#todos'), tools = $('#tools');
  const todoList = t?.todos ?? [];
  todos.classList.toggle('hidden', !todoList.length);
  if (todoList.length) {
    const done = todoList.filter(x => x.status === 'completed').length;
    todos.innerHTML = `<h3>TÂCHES <small>${done}/${todoList.length}</small></h3>` + todoList.slice(0, 6).map(x =>
      `<div class="line todo ${x.status}">${x.status === 'completed' ? '☒' : '☐'} ${esc(x.status === 'in_progress' && x.activeForm ? x.activeForm : x.content)}</div>`).join('');
  }
  renderTools(t);
  requestAnimationFrame(fitActive);
}

// ── RUNNER: .NET launch profiles and npm scripts of the current session's project ──
// Click, or Ctrl+Shift+R then ↑↓←→ · Entrée lancer / logs · s stop · r relancer · t Windows Terminal · o navigateur.
const targetsOf = new Map<string, RunTarget[] | 'loading'>();
let runnerFocus = false;
let runnerSel: string | undefined;    // 'run:<id>' or 'target:<id>'
let runnerOpen: string | undefined;   // run whose longer log is shown
let runnerFolded = localStorage.getItem('mc.runnerFold') === '1'; // profiles hidden, runs still shown
const runLogs = new Map<string, string[]>();
let runnerHtml = '';
let runnerSelShown: string | undefined;
let logFetch = 0;
const RUN_WORD: Record<string, string> = { building: 'Build…', running: 'En cours', stopping: 'Arrêt…', stopped: 'Arrêté', failed: 'Échec' };
const RUN_ICON: Record<string, string> = { building: '◌', running: '●', stopping: '◌', stopped: '■', failed: '✕' };
function runnerRoot() { const t = activeTab(); return t ? projectOf(t.cwd).path : undefined; }
function runnerItems(): string[] {
  const root = runnerRoot();
  if (!root) return [];
  const runs = (state.runs ?? []).filter(r => norm(r.root) === norm(root));
  const targets = targetsOf.get(root);
  return [...runs.map(r => `run:${r.id}`), ...(runnerFolded || !Array.isArray(targets) ? [] : targets.map(t => `target:${t.id}`))];
}
function renderRunner() {
  const el = $('#runner');
  const root = showFull() ? undefined : runnerRoot();
  if (!root) { el.classList.add('hidden'); return; }
  let targets = targetsOf.get(root);
  if (!targets) {
    targetsOf.set(root, 'loading');
    void window.ccp.runnerTargets(root).then(list => { targetsOf.set(root, list); renderRunner(); requestAnimationFrame(fitActive); });
    targets = 'loading';
  }
  const allRuns = state.runs ?? [];
  const runs = allRuns.filter(r => norm(r.root) === norm(root));
  const list = Array.isArray(targets) ? targets : [];
  el.classList.toggle('hidden', !runs.length && !list.length);
  el.classList.toggle('focus', runnerFocus);
  if (!runs.length && !list.length) return;
  const elsewhere = allRuns.filter(r => norm(r.root) !== norm(root) && (r.status === 'running' || r.status === 'building')).length;
  const hint = runnerFocus ? 'Entrée lancer/logs · s stop · r relancer · t terminal · o navigateur · Échap' : 'Ctrl+Shift+R';
  const sel = (key: string) => (runnerFocus && runnerSel === key ? ' cursor' : '');
  const runHtml = (r: RunInfo) => {
    const alive = r.status === 'running' || r.status === 'building' || r.status === 'stopping';
    const open = runnerOpen === r.id;
    const log = open ? (runLogs.get(r.id) ?? r.tail) : r.tail;
    return `<div class="run${sel(`run:${r.id}`)}${open ? ' open' : ''}" data-run="${esc(r.id)}">`
      + `<span class="rs-${r.status}">${RUN_ICON[r.status]}</span> <b>${esc(r.project)}</b> <span class="dim">›</span> ${esc(r.profile)} `
      + `<span class="rs-${r.status} word">${RUN_WORD[r.status]}${r.status === 'failed' && r.exitCode != null ? ` (${r.exitCode})` : ''}</span>`
      + r.urls.map(u => ` <a class="url" data-url="${esc(u)}">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('')
      + `<span class="acts"><span data-act="terminal" title="Ouvrir les logs dans Windows Terminal (t)">logs ↗</span>`
      + (alive ? `<span data-act="stop" title="Arrêter (s)">■</span><span data-act="restart" title="Relancer (r)">↻</span>`
        : `<span data-act="restart" title="Relancer (r)">▶</span><span data-act="remove" title="Retirer (Suppr)">×</span>`)
      + `</span></div><pre class="tail${open ? ' long' : ''}" data-run="${esc(r.id)}">${esc(log.slice(open ? -400 : -3).join('\n'))}</pre>`;
  };
  const byProject = new Map<string, RunTarget[]>();
  for (const t of list) { const k = `${t.project}|${t.kind}`; byProject.set(k, [...(byProject.get(k) ?? []), t]); }
  const running = new Set(runs.filter(r => r.status !== 'stopped' && r.status !== 'failed').map(r => r.id));
  // A grid: project names in one column, so that the profiles of every project start at the same place.
  const targetsHtml = runnerFolded || !byProject.size ? '' : '<div class="tgrid">' + [...byProject.values()].map(ts => `<span class="tp">${esc(ts[0].project)} <small>${ts[0].kind === 'dotnet' ? '.NET' : 'npm'}</small></span><span class="tchips">`
    + ts.map(t => `<span class="target${sel(`target:${t.id}`)}${running.has(t.id) ? ' on' : ''}" data-target="${esc(t.id)}" title="${esc(t.detail ?? t.profile)}${t.urls ? ` · ${esc(t.urls)}` : ''}">${running.has(t.id) ? '●' : '▶'} ${esc(t.profile)}</span>`).join('') + '</span>').join('') + '</div>';
  const html = `<h3><span class="fold" data-act="fold">${runnerFolded ? '▸' : '▾'} RUNNER</span><small>${elsewhere ? `${elsewhere} en cours ailleurs · ` : ''}${hint}</small></h3>`
    + `<div class="rbody">${runs.map(runHtml).join('')}${targetsHtml}</div>`;
  if (html !== runnerHtml) {
    const openedNow = !!runnerOpen && !el.querySelector('pre.tail.long');
    const keep = keepScroll(el, ['.rbody', 'pre.tail.long']);
    el.innerHTML = runnerHtml = html;
    keep(['pre.tail.long']); // the log follows new lines while you are at its end, and stays put if you scrolled up
    const log = el.querySelector<HTMLElement>('pre.tail.long');
    if (log && openedNow) log.scrollTop = log.scrollHeight;
    if (runnerSel !== runnerSelShown) { runnerSelShown = runnerSel; el.querySelector<HTMLElement>('.cursor')?.scrollIntoView({ block: 'nearest' }); }
  }
  if (runnerOpen && Date.now() - logFetch > 300) { // longer log of the opened run
    logFetch = Date.now();
    const id = runnerOpen;
    void window.ccp.runLog(id, 400).then(lines => { const old = runLogs.get(id); runLogs.set(id, lines); if (old?.length !== lines.length || old?.at(-1) !== lines.at(-1)) renderRunner(); });
  }
}
function runnerAct(act: string, id?: string) {
  const root = runnerRoot();
  if (act === 'fold') { runnerFolded = !runnerFolded; localStorage.setItem('mc.runnerFold', runnerFolded ? '1' : '0'); if (runnerFolded && runnerSel?.startsWith('target:')) runnerSel = undefined; }
  else if (!id) return;
  else if (act === 'start' && root) { window.ccp.runStart(root, id); notice('Lancement…'); }
  else if (act === 'stop') window.ccp.runStop(id);
  else if (act === 'restart' && root) window.ccp.runStart(root, id);
  else if (act === 'remove') { window.ccp.runRemove(id); if (runnerOpen === id) runnerOpen = undefined; }
  else if (act === 'terminal') { window.ccp.runTerminal(id); notice('Logs ouverts dans Windows Terminal'); }
  else if (act === 'logs') { runnerOpen = runnerOpen === id ? undefined : id; logFetch = 0; }
  else if (act === 'browser') { const u = state.runs?.find(r => r.id === id)?.urls[0]; if (u) window.ccp.openExternal(u); else notice('Pas encore d’adresse'); }
  renderRunner();
  requestAnimationFrame(fitActive);
}
function setRunnerFocus(on: boolean) {
  runnerFocus = on;
  if (on) {
    toolsFocus = false;
    for (const x of terms.values()) x.term.blur();
    (document.activeElement as HTMLElement | null)?.blur();
    const items = runnerItems();
    if (!runnerSel || !items.includes(runnerSel)) runnerSel = items[0];
  }
  renderRunner(); renderTools(activeTab());
  requestAnimationFrame(fitActive);
  if (!on) showActive();
}
$('#runner').addEventListener('mousedown', e => {
  const el = e.target as HTMLElement;
  if (el.closest('pre.tail')) return; // let the log be selected
  e.preventDefault();
  const url = el.closest<HTMLElement>('[data-url]');
  if (url) return window.ccp.openExternal(url.dataset.url!);
  const act = el.closest<HTMLElement>('[data-act]')?.dataset.act;
  const run = el.closest<HTMLElement>('[data-run]')?.dataset.run;
  const target = el.closest<HTMLElement>('[data-target]')?.dataset.target;
  if (act === 'fold') return runnerAct('fold');
  if (run) { runnerSel = `run:${run}`; return runnerAct(act ?? 'logs', run); }
  if (target) {
    runnerSel = `target:${target}`;
    const r = state.runs?.find(x => x.id === target);
    return r && r.status !== 'stopped' && r.status !== 'failed' ? runnerAct('logs', target) : runnerAct('start', target);
  }
});

// ── OUTILS & FICHIERS: click a line, or Ctrl+Shift+T then ↑↓ / Entrée, to see what the tool did ──
let toolsFocus = false;               // the panel has the keyboard
let toolSel: string | undefined;      // selected tool id
let toolOpen: string | undefined;     // tool whose detail is shown
const details = new Map<string, ToolDetail & { status: string }>(); // `${tab}:${tool}` → detail
function renderTools(t?: Tab) {
  const tools = $('#tools');
  const all = t?.tools ?? [];
  tools.classList.toggle('hidden', !t || !all.length);
  tools.classList.toggle('focus', toolsFocus);
  if (!t || !all.length) return;
  const list = toolsFocus || toolOpen ? all : all.slice(-5);
  const files = Object.entries(t.files);
  const hint = toolsFocus ? '↑↓ choisir · Entrée détail · Échap retour' : `${files.length} modifiés · Ctrl+Shift+T`;
  const html = `<h3>OUTILS & FICHIERS <small>${hint}</small></h3><div class="tlist">` + list.map(x => {
    const open = x.id === toolOpen;
    return `<div class="line tool${x.id === toolSel && toolsFocus ? ' cursor' : ''}${open ? ' open' : ''}" data-tool="${esc(x.id)}">`
      + `<span class="caret">${open ? '▾' : '▸'}</span> <span class="${x.status}">${x.status === 'running' ? '◌' : x.status === 'ok' ? '✓' : '✗'}</span> <b>${esc(x.name)}</b> <span class="s">${esc(x.summary)}</span></div>`
      + (open ? `<div class="detail">${detailHtml(t, x)}</div>` : '');
  }).join('') + '</div>'
    + (files.length ? `<div class="line files">✎ ${files.slice(-6).map(([f, n]) => esc(base(f)) + (n > 1 ? `×${n}` : '')).join('  ')}</div>` : '');
  // State updates arrive many times a second: only rebuild when something changed, and keep
  // where the user scrolled to (in the list and in the detail).
  if (html === toolsHtml) return;
  toolsHtml = html;
  const keep = keepScroll(tools, ['.tlist', '.detail']);
  tools.innerHTML = html;
  keep();
  const focusKey = `${toolSel}|${toolOpen}`;
  if (focusKey !== toolsFocusKey) { // the selection moved: bring it into view
    toolsFocusKey = focusKey;
    (tools.querySelector<HTMLElement>('.tool.cursor') ?? tools.querySelector<HTMLElement>('.tool.open'))?.scrollIntoView({ block: 'nearest' });
  }
}
let toolsHtml = '';
let toolsFocusKey = '';
/** Saves the scroll position of some children; the returned function puts it back after a rebuild. */
function keepScroll(root: HTMLElement, sels: string[]) {
  const saved = sels.map(sel => { const el = root.querySelector<HTMLElement>(sel); return el && { sel, top: el.scrollTop, bottom: el.scrollHeight - el.scrollTop - el.clientHeight < 4 }; });
  return (stickToBottom: string[] = []) => {
    for (const s of saved) {
      if (!s) continue;
      const el = root.querySelector<HTMLElement>(s.sel);
      if (!el) continue;
      el.scrollTop = s.bottom && stickToBottom.includes(s.sel) ? el.scrollHeight : s.top;
    }
  };
}
function detailHtml(t: Tab, x: Tab['tools'][number]) {
  const key = `${t.id}:${x.id}`;
  const d = details.get(key);
  if (!d || d.status !== x.status) { // not loaded yet, or the tool finished since
    void window.ccp.toolDetail(t.id, x.id).then(r => { details.set(key, { ...(r ?? { name: x.name, input: {} }), status: x.status }); renderTools(activeTab()); requestAnimationFrame(fitActive); });
    if (!d) return '<span class="dim">…</span>';
  }
  const inp = d.input ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  const pre = (text: string, cls = '') => `<pre class="${cls}">${esc(text)}</pre>`;
  const diff = (o: string, n: string) => '<pre class="diff">' + [
    ...String(o ?? '').split('\n').map(l => `<span class="del">- ${esc(l)}</span>`),
    ...String(n ?? '').split('\n').map(l => `<span class="add">+ ${esc(l)}</span>`)].join('\n') + '</pre>';
  const parts: string[] = [];
  const path = inp.file_path ?? inp.notebook_path ?? inp.path;
  switch (d.name) {
    case 'Bash':
      parts.push(`<pre class="cmd">$ ${esc(str(inp.command ?? ''))}</pre>`);
      if (inp.description) parts.push(`<div class="dim">${esc(inp.description)}</div>`);
      break;
    case 'Edit':
      parts.push(`<div class="path">${esc(path ?? '')}${inp.replace_all ? ' <span class="dim">(toutes les occurrences)</span>' : ''}</div>`, diff(inp.old_string, inp.new_string));
      break;
    case 'MultiEdit':
      parts.push(`<div class="path">${esc(path ?? '')}</div>`, ...(inp.edits ?? []).map((e: any) => diff(e.old_string, e.new_string)));
      break;
    case 'Write':
      parts.push(`<div class="path">${esc(path ?? '')}</div>`, pre(str(inp.content ?? ''), 'add'));
      break;
    case 'Read':
      parts.push(`<div class="path">${esc(path ?? '')}${inp.offset || inp.limit ? ` <span class="dim">lignes ${inp.offset ?? 1}–${(inp.offset ?? 1) + (inp.limit ?? 0)}</span>` : ''}</div>`);
      break;
    case 'Grep': case 'Glob':
      parts.push(`<div class="path">${esc(str(inp.pattern ?? ''))}${path ? ` <span class="dim">dans ${esc(path)}</span>` : ''}</div>`);
      break;
    case 'TodoWrite':
      parts.push(pre((inp.todos ?? []).map((td: any) => `${td.status === 'completed' ? '☒' : '☐'} ${td.content}`).join('\n')));
      break;
    default:
      if (Object.keys(inp).length) parts.push(pre(str(inp)));
  }
  if (d.error) parts.push(`<div class="lbl err">Erreur</div>`, pre(d.error, 'err'));
  else if (d.output && !['Edit', 'MultiEdit', 'Write', 'TodoWrite'].includes(d.name)) parts.push(`<div class="lbl">Résultat</div>`, pre(d.output));
  else if (x.status === 'running') parts.push('<div class="dim">en cours…</div>');
  return parts.join('');
}
function setToolsFocus(on: boolean) {
  toolsFocus = on;
  if (on && runnerFocus) { runnerFocus = false; renderRunner(); }
  const t = activeTab();
  if (on) {
    for (const x of terms.values()) x.term.blur();
    (document.activeElement as HTMLElement | null)?.blur();
    if (!t?.tools.some(x => x.id === toolSel)) toolSel = t?.tools.at(-1)?.id;
  } else toolOpen = undefined;
  renderTools(t);
  requestAnimationFrame(fitActive);
  if (!on) showActive();
}
function moveTool(d: number) {
  const ids = activeTab()?.tools.map(x => x.id) ?? [];
  if (!ids.length) return;
  const i = ids.indexOf(toolSel ?? '');
  toolSel = ids[Math.max(0, Math.min(ids.length - 1, (i < 0 ? ids.length - 1 : i) + d))];
  if (toolOpen) toolOpen = toolSel; // the detail follows the selection
  renderTools(activeTab());
  requestAnimationFrame(fitActive);
}
$('#tools').addEventListener('mousedown', e => {
  const line = (e.target as HTMLElement).closest<HTMLElement>('.tool[data-tool]');
  if (!line) { if ((e.target as HTMLElement).closest('.detail')) return; return; }
  e.preventDefault(); // keep the keyboard out of the terminal
  const id = line.dataset.tool!;
  if (!toolsFocus) setToolsFocus(true);
  toolSel = id;
  toolOpen = toolOpen === id ? undefined : id;
  renderTools(activeTab());
  requestAnimationFrame(fitActive);
});

const modelLabel = (id?: string) => {
  if (!id) return '…';
  const parts = id.replace(/^claude-/, '').replace(/\[.*\]$/, '').split('-').filter(p => !/^\d{8}$/.test(p));
  const words = parts.filter(p => !/^\d+$/.test(p)).map(w => w[0].toUpperCase() + w.slice(1));
  return [words.join(' '), parts.filter(p => /^\d+$/.test(p)).join('.')].filter(Boolean).join(' ');
};
const meter = (pct: number, n = 10) => { const f = Math.max(0, Math.min(n, Math.round(pct / 100 * n))); return '█'.repeat(f) + '░'.repeat(n - f); };
const dur = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };

function renderStatus() {
  const t = activeTab();
  const el = $('#status');
  el.classList.toggle('hidden', !t);
  if (!t) return;
  const s = t.status ?? {};
  const g = t.git;
  const dirty = g && g.staged + g.modified + g.untracked > 0;
  const pct = Math.round(s.context_window?.used_percentage ?? 0);
  const five = s.rate_limits?.five_hour;
  el.innerHTML = `
    <div class="l1"><span class="model">[${esc(modelLabel(s.model?.id) || s.model?.display_name || '…')}]</span><span class="pipe"> | </span><span class="dir">${esc(base(s.workspace?.current_dir ?? t.cwd))}</span>${g ? `<span class="git"> git:(${esc(g.branch)}${dirty ? '*' : ''})</span>` : ''}</div>
    <div class="l2"><span class="lbl">Context </span><span class="ctx ${pct >= 90 ? 'max' : pct >= 80 ? 'hi' : ''}"><span class="bar">${meter(pct)}</span> ${pct}%</span>${five ? `<span class="lbl"> | Usage </span><span class="use"><span class="bar">${meter(five.used_percentage)}</span> ${Math.round(five.used_percentage)}%</span><span class="lbl"> (resets in ${dur(five.resets_at * 1000 - Date.now())})</span>` : ''}${s.cost ? `<span class="lbl"> | </span><span class="cost">$${(s.cost.total_cost_usd ?? 0).toFixed(2)}</span>` : ''}</div>`;
}

// ───────────────────────── new task ─────────────────────────

/** Every known project: configured repos, plus the projects of open and recent sessions, plus folders picked here. */
const pickedByProfile = new Map<string, Repo[]>();
const pickedFolders = () => { if (!pickedByProfile.has(profile)) pickedByProfile.set(profile, []); return pickedByProfile.get(profile)!; };
let chosenProject: string | undefined; // the user's choice in the menu, kept until they change it
function allProjects(): Repo[] {
  const map = new Map<string, Repo>();
  for (const r of [...state.repos, ...pickedFolders()]) map.set(norm(r.path), r);
  for (const t of state.tabs) { const p = projectOf(t.cwd); map.set(norm(p.path), map.get(norm(p.path)) ?? p); }
  for (const e of state.existing) { const p = projectOf(e.cwd); map.set(norm(p.path), map.get(norm(p.path)) ?? p); }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
}
function renderProjects() {
  const sel = $<HTMLSelectElement>('#project');
  if (document.activeElement === sel) return; // don't rebuild a menu the user is using
  const t = activeTab();
  const current = chosenProject ?? (t ? projectOf(t.cwd).path : state.repos[0]?.path ?? '');
  sel.innerHTML = allProjects().map(r => `<option value="${esc(r.path)}" title="${esc(r.path)}"${norm(r.path) === norm(current) ? ' selected' : ''}>${esc(r.name)}</option>`).join('')
    + '<option value="__pick__">Autre dossier…</option>';
}
$<HTMLSelectElement>('#project').addEventListener('change', async e => {
  const sel = e.target as HTMLSelectElement;
  if (sel.value !== '__pick__') { chosenProject = sel.value; return; }
  const dir = await window.ccp.pickFolder();
  if (dir) { if (!pickedFolders().some(r => norm(r.path) === norm(dir))) pickedFolders().push({ name: base(dir), path: dir }); chosenProject = dir; }
  sel.blur();
  renderProjects();
});
// In a session, the new-task bar is hidden: Ctrl+Shift+N shows it in the middle of the window, over a grey veil.
// In the full list (no session open), it stays in place under the list.
let taskModal = false;
function renderTaskBar() {
  if (showFull()) taskModal = false;
  const modal = taskModal;
  $('#newtask').classList.toggle('hidden', !showFull() && !modal);
  $('#newtask').classList.toggle('modal', modal);
  $('#backdrop').classList.toggle('hidden', !modal && !infoFor && !settingsOpen);
  $<HTMLInputElement>('#task').placeholder = modal ? 'Nouvelle tâche… (Entrée : lancer · Échap : annuler)' : 'Nouvelle tâche… (Entrée seule : session vide)';
}
function openTask() {
  if (!showFull()) { taskModal = true; pendingDelete = undefined; toolsFocus = false; toolOpen = undefined; render(); }
  requestAnimationFrame(() => $<HTMLInputElement>('#task').focus());
}
function closeTask() {
  if (!taskModal) return;
  taskModal = false;
  $<HTMLInputElement>('#task').value = '';
  render();
  showActive(); // keyboard back to the terminal
}
$('#backdrop').addEventListener('mousedown', e => { e.preventDefault(); closeTask(); closeInfo(); closeSettings(); });

// ── session sheet: details (id, folder, dates…) and rename. i / F2 / "détails" on a row, F2 on the open session ──
let infoFor: { tabId?: string; sessionId?: string; cwd?: string } | undefined;
const dateTime = (t?: number) => (t ? new Date(t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : undefined);
const size = (n?: number) => (n == null ? undefined : n < 1024 ? `${n} o` : n < 1048576 ? `${Math.round(n / 1024)} Ko` : `${(n / 1048576).toFixed(1)} Mo`);
async function openInfo(key: string) {
  const kind = key.slice(0, 1), id = key.slice(2);
  const tab = kind === 't' ? state.tabs.find(t => t.id === id) : undefined;
  const e = kind === 's' ? state.existing.find(x => x.sessionId === id) : undefined;
  if (!tab && !e) return;
  const target = { tabId: tab?.id, sessionId: tab?.sessionId ?? e?.sessionId, cwd: tab?.cwd ?? e?.cwd };
  // Open at once with what the list knows, then fill in the details (reading the transcript can take a second).
  infoFor = target;
  pendingDelete = undefined;
  const name = $<HTMLInputElement>('#info-name');
  const initial = name.value = tab?.title ?? e?.title ?? '';
  $('#info-fields').innerHTML = `<dt>ID</dt><dd>${esc(target.sessionId ?? '…')}</dd>`;
  $('#info').classList.remove('hidden');
  for (const t of terms.values()) t.term.blur();
  render();
  requestAnimationFrame(() => { name.focus(); name.select(); });
  const i = await window.ccp.sessionInfo({ tabId: target.tabId, sessionId: target.sessionId });
  if (infoFor !== target) return; // closed (or reopened on another session) meanwhile
  // The address for other sessions (their SendMessage / ListAgents): the registered name, not the id.
  const p = i.peer;
  const peerNote = !p?.live ? 'injoignable : la session ne tourne pas (seule une session en cours reçoit des messages)'
    : !p.name ? 'pas encore de nom : Claude Code lui en donne un après le premier message, ou renomme-la ci-dessus'
    : p.shared ? `${p.shared} autre${p.shared > 1 ? 's' : ''} session${p.shared > 1 ? 's portent' : ' porte'} ce nom : renomme-la pour qu'elle soit joignable sans ambiguïté` : '';
  const fields: [string, string | undefined, boolean?][] = [
    ['Nom pour les autres sessions', p?.live && p.name ? p.name : undefined, true],
    ['', peerNote || undefined],
    ['ID', i.sessionId ?? 'pas encore attribué (aucun message envoyé)', !!i.sessionId],
    ['Dossier', i.cwd, true],
    ['Branche', i.branch],
    ['État', i.state && [STATE_WORD[i.state], i.model].filter(Boolean).join(' · ')],
    ['Créée', dateTime(i.createdAt)],
    ['Modifiée', dateTime(i.lastModified)],
    ['Taille', size(i.fileSize)],
    ['Tag', i.tag],
    ['Premier message', i.firstPrompt],
    ['Transcription', i.transcript, true],
  ];
  $('#info-fields').innerHTML = fields.filter(([, v]) => v).map(([k, v, copy]) =>
    `<dt>${k}</dt><dd${copy ? ` class="copy" data-copy="${esc(v!)}" title="Copier"` : !k ? ' class="note"' : ''}>${esc(v!)}</dd>`).join('');
  if (name.value === initial && i.title !== initial) { name.value = i.title; name.select(); } // not edited yet
}
function closeInfo() {
  if (!infoFor) return;
  infoFor = undefined;
  $('#info').classList.add('hidden');
  render();
  if (showFull()) applyCursor(); else showActive();
}
$('#info-fields').addEventListener('click', e => {
  const v = (e.target as HTMLElement).closest<HTMLElement>('[data-copy]')?.dataset.copy;
  if (v) window.ccp.writeClipboard(v).then(() => notice('Copié'), () => notice('Copie impossible'));
});
$('#info').addEventListener('submit', async e => {
  e.preventDefault();
  if (!infoFor) return;
  const r = await window.ccp.renameSession(infoFor, $<HTMLInputElement>('#info-name').value);
  if (!r.ok) return notice(r.error ?? 'Renommage impossible');
  notice('Session renommée');
  closeInfo();
});
$('#newtask').addEventListener('submit', e => {
  e.preventDefault();
  const input = $<HTMLInputElement>('#task');
  const cwd = $<HTMLSelectElement>('#project').value;
  if (!cwd) return;
  window.ccp.newSession(cwd, input.value, profile);
  input.value = '';
  if (taskModal) { taskModal = false; render(); }
});

// ───────────────────────── interface settings ─────────────────────────

const ZONE_EL: Record<Zone, string> = { left: '#zone-left', top: '#zone-top', bottom: '#zone-bottom', right: '#zone-right', hidden: '#zone-hidden' };
/** Puts the settings on the page: each block moved into its zone, hidden parts (body.no-<key>), side widths. */
function applyUi() {
  for (const z of ZONES) { const el = $(ZONE_EL[z]); for (const b of ui.layout[z]) el.appendChild($(`#${b}`)); }
  const body = document.body;
  for (const [k] of SHOW) body.classList.toggle(`no-${k}`, !ui.show[k]);
  body.style.setProperty('--left-w', `${ui.leftWidth}px`);
  body.style.setProperty('--right-w', `${ui.rightWidth}px`);
  // A hidden panel can't keep the keyboard.
  if (zoneOf('runner') === 'hidden' && runnerFocus) setRunnerFocus(false);
  if (zoneOf('tools') === 'hidden' && toolsFocus) setToolsFocus(false);
  render();
  requestAnimationFrame(fitActive);
}
let settingsOpen = false;
$('#settings-show').innerHTML = [...new Set(SHOW.map(s => s[1]))].map(g => `<fieldset><legend>Afficher · ${esc(g)}</legend>${
  SHOW.filter(s => s[1] === g).map(([k, , label]) => `<label><input type="checkbox" name="${k}" /> ${esc(label)}</label>`).join('')}</fieldset>`).join('');
/** The sketch of the window in the sheet: one chip per block, in its zone. */
function renderLayoutEditor() {
  for (const z of ZONES) {
    const el = document.querySelector<HTMLElement>(`#settings .lz[data-zone="${z}"]`)!;
    el.querySelectorAll('.chip').forEach(c => c.remove());
    for (const b of ui.layout[z]) el.insertAdjacentHTML('beforeend',
      `<div class="chip${b === 'list' ? ' list' : ''}" draggable="true" tabindex="0" data-block="${b}" title="Glisser vers une autre zone">${esc(BLOCKS[b])}</div>`);
  }
}
function renderPresets() {
  $('#preset-list').innerHTML = ui.presets.length
    ? ui.presets.map((p, i) => `<span class="preset${p.name === ui.current ? ' on' : ''}" data-preset="${i}" tabindex="0" title="Appliquer (Entrée) · Suppr : supprimer">${esc(p.name)}<span class="px" data-preset-del="${i}" title="Supprimer">×</span></span>`).join('')
    : '<span class="none">Aucune pour l’instant : donne un nom à la disposition actuelle pour l’enregistrer.</span>';
}
function syncSettings() {
  const f = $<HTMLFormElement>('#settings');
  for (const [k] of SHOW) { const c = f.querySelector<HTMLInputElement>(`input[name="${k}"]`); if (c) c.checked = ui.show[k]; }
  renderLayoutEditor();
  renderPresets();
}
/** Applies the layout as the sketch shows it now. */
function commitEditor() {
  const l: Record<string, unknown> = {};
  for (const z of ZONES) l[z] = [...document.querySelectorAll<HTMLElement>(`#settings .lz[data-zone="${z}"] .chip`)].map(c => c.dataset.block);
  ui.layout = cleanLayout(l);
  saveUi(); applyUi(); renderLayoutEditor();
}
function openSettings() {
  settingsOpen = true;
  pendingDelete = undefined;
  if (taskModal) { taskModal = false; $<HTMLInputElement>('#task').value = ''; }
  if (infoFor) { infoFor = undefined; $('#info').classList.add('hidden'); }
  syncSettings();
  $('#settings').classList.remove('hidden');
  for (const t of terms.values()) t.term.blur();
  render();
  requestAnimationFrame(() => document.querySelector<HTMLElement>('#settings .chip')?.focus());
}
function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  $('#settings').classList.add('hidden');
  render();
  if (showFull()) applyCursor(); else showActive();
}

// ── saved layouts: everything the sheet sets, under a name; Ctrl+Shift+D goes to the next one ──
function applyPreset(i: number) {
  const p = ui.presets[i];
  if (!p) return;
  Object.assign(ui, copyArrangement(p));
  ui.current = p.name;
  saveUi(); applyUi();
  if (settingsOpen) syncSettings();
}
function savePreset() {
  const input = $<HTMLInputElement>('#preset-name');
  const name = input.value.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) { input.focus(); return notice('Donne un nom à la disposition'); }
  const p: Preset = { name, ...copyArrangement(ui) };
  const i = ui.presets.findIndex(x => x.name === name);
  if (i >= 0) ui.presets[i] = p; else ui.presets.push(p);
  ui.current = name;
  input.value = '';
  saveUi(); renderPresets();
  notice(i >= 0 ? `Disposition « ${name} » mise à jour` : `Disposition « ${name} » enregistrée`);
}
function deletePreset(i: number) {
  const [p] = ui.presets.splice(i, 1);
  if (!p) return;
  if (ui.current === p.name) ui.current = undefined;
  saveUi(); renderPresets();
  notice(`Disposition « ${p.name} » supprimée`);
}
function nextPreset() {
  if (!ui.presets.length) return notice('Aucune disposition enregistrée : Ctrl+, pour en créer une');
  const n = (ui.presets.findIndex(p => p.name === ui.current) + 1) % ui.presets.length;
  applyPreset(n);
  notice(`Disposition : ${ui.presets[n].name}${ui.presets.length > 1 ? ` (${n + 1}/${ui.presets.length})` : ''}`);
}

$('#settings').addEventListener('change', e => {
  const el = e.target as HTMLInputElement;
  if (!SHOW.some(([k]) => k === el.name)) return;
  ui.show[el.name as ShowKey] = el.checked;
  saveUi(); applyUi();
});
$('#settings').addEventListener('submit', e => e.preventDefault()); // Entrée in the name field: keydown below
$('#settings').addEventListener('click', e => {
  const el = e.target as HTMLElement;
  const del = el.closest<HTMLElement>('[data-preset-del]');
  if (del) return deletePreset(Number(del.dataset.presetDel));
  const p = el.closest<HTMLElement>('[data-preset]');
  if (p) return applyPreset(Number(p.dataset.preset));
  if (el.id === 'preset-save') return savePreset();
});
$('#settings-reset').addEventListener('click', () => {
  ui = { ...defaultUi(), presets: ui.presets }; // the saved layouts stay
  saveUi(); applyUi(); syncSettings(); notice('Réglages par défaut');
});
$('#open-settings').addEventListener('click', () => (settingsOpen ? closeSettings() : openSettings()));

// Drag and drop in the sketch: the chip moves live to where it would land; dropped → applied, cancelled → put back.
let dragged: HTMLElement | undefined;
let dropped = false;
const lay = $('#settings');
lay.addEventListener('dragstart', e => {
  const chip = (e.target as HTMLElement).closest<HTMLElement>('.chip');
  if (!chip) return;
  dragged = chip; dropped = false;
  chip.classList.add('dragging');
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', chip.dataset.block!); }
});
lay.addEventListener('dragover', e => {
  const zone = (e.target as HTMLElement).closest<HTMLElement>('.lz');
  if (!zone || !dragged) return;
  if (zone.dataset.zone === 'hidden' && dragged.dataset.block === 'list') return; // the list can't be hidden: no drop
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('#settings .lz.over').forEach(z => { if (z !== zone) z.classList.remove('over'); });
  zone.classList.add('over');
  const across = zone.classList.contains('hz');
  const before = [...zone.querySelectorAll<HTMLElement>('.chip:not(.dragging)')].find(c => {
    const r = c.getBoundingClientRect();
    return across ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
  });
  if (before) { if (dragged.nextElementSibling !== before) zone.insertBefore(dragged, before); }
  else if (zone.lastElementChild !== dragged) zone.appendChild(dragged);
});
lay.addEventListener('drop', e => { if (dragged) { e.preventDefault(); dropped = true; } });
lay.addEventListener('dragend', () => {
  const chip = dragged;
  dragged = undefined;
  document.querySelectorAll('#settings .lz.over').forEach(z => z.classList.remove('over'));
  chip?.classList.remove('dragging');
  if (!dropped) return renderLayoutEditor();
  commitEditor();
  if (chip) document.querySelector<HTMLElement>(`#settings .chip[data-block="${chip.dataset.block}"]`)?.focus();
});
// Keyboard in the sheet: on a chip ← → change its zone, ↑ ↓ its place; on a saved layout Entrée applies, Suppr deletes.
lay.addEventListener('keydown', e => {
  const el = e.target as HTMLElement;
  if (el.id === 'preset-name' && e.key === 'Enter') { e.preventDefault(); return savePreset(); }
  const chip = el.closest<HTMLElement>('.chip');
  if (chip) {
    const b = chip.dataset.block as Block;
    const z = zoneOf(b);
    const i = ui.layout[z].indexOf(b);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      let zi = ZONES.indexOf(z);
      do zi = (zi + (e.key === 'ArrowRight' ? 1 : -1) + ZONES.length) % ZONES.length; while (b === 'list' && ZONES[zi] === 'hidden');
      ui.layout[z].splice(i, 1);
      ui.layout[ZONES[zi]].push(b);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const j = i + (e.key === 'ArrowDown' ? 1 : -1);
      if (j < 0 || j >= ui.layout[z].length) return void e.preventDefault();
      [ui.layout[z][i], ui.layout[z][j]] = [ui.layout[z][j], ui.layout[z][i]];
    } else return;
    e.preventDefault();
    saveUi(); applyUi(); renderLayoutEditor();
    document.querySelector<HTMLElement>(`#settings .chip[data-block="${b}"]`)?.focus();
    return;
  }
  const p = el.closest<HTMLElement>('[data-preset]');
  if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); applyPreset(Number(p.dataset.preset)); }
  else if (p && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deletePreset(Number(p.dataset.preset)); }
});

// Side zones: drag their edge to change the width (double-click: default width).
document.querySelectorAll<HTMLElement>('.splitter').forEach(sp => {
  const side = sp.dataset.side as 'left' | 'right';
  const set = (w: number) => {
    if (side === 'left') ui.leftWidth = w; else ui.rightWidth = w;
    document.body.style.setProperty(`--${side}-w`, `${w}px`);
  };
  sp.addEventListener('mousedown', e => {
    e.preventDefault();
    sp.classList.add('drag');
    const zone = sp.parentElement!;
    const move = (m: MouseEvent) => {
      const r = zone.getBoundingClientRect();
      set(Math.round(Math.max(180, Math.min(window.innerWidth * 0.45, side === 'left' ? m.clientX - r.left : r.right - m.clientX))));
    };
    const up = () => { sp.classList.remove('drag'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); saveUi(); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  sp.addEventListener('dblclick', () => { set(SIDE_W); saveUi(); });
});

// ───────────────────────── Dépôts: links, pipelines, open PRs (Ctrl+Shift+G) ─────────────────────────
// The main process answers at once with what it knows and sends the update when it has it (repos.ts).
// While the view is open it asks again every 30 s; the main process only calls the hosts when its data is 2 min old.
let reposOpen = false;
let reposData: ReposState | undefined;
let reposTimer: number | undefined;
/** Long lists are folded: your PRs and review requests always shown, then a few others; "… N autres" unfolds a repo. */
const reposUnfolded = new Set<string>();
const FOLD_PRS = 5, FOLD_PIPES = 6;
/** Repos reduced to their title line (click the title, or "Tout réduire"); kept across launches. A filter shows them whole. */
const REPOS_COLLAPSED = 'mc.repos.collapsed';
const reposCollapsed = new Set<string>((() => { try { const v = JSON.parse(localStorage.getItem(REPOS_COLLAPSED) ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } })());
const saveReposCollapsed = () => localStorage.setItem(REPOS_COLLAPSED, JSON.stringify([...reposCollapsed]));
const PIPE: Record<PipelineInfo['status'], [string, string]> = {
  ok: ['●', 'réussie'], warn: ['◐', 'partielle'], failed: ['✕', 'en échec'], running: ['◌', 'en cours'], cancelled: ['■', 'annulée'], other: ['∙', ''],
};
const since = (iso?: string) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? `il y a ${ago(t)}` : ''; };
const link = (url: string | undefined, text: string, cls = '') => (url ? `<span class="${cls}" data-url="${esc(url)}" title="${esc(url)}">${esc(text)}</span>` : '');
async function loadRepos(force: boolean) {
  const want = profile;
  const s = await window.ccp.reposStatus(want, force);
  if (!reposOpen || want !== profile) return;
  // Keep the last data while a refresh runs; take the answer only if it knows something.
  if (s.at || !reposData) reposData = s; else reposData = { ...reposData, loading: s.loading };
  renderRepos();
}
window.ccp.onRepos((p, s) => {
  if (p !== (currentProfile()?.name ?? '')) return;
  reposData = s;
  if (reposOpen) renderRepos();
});
function openRepos() {
  if (settingsOpen) closeSettings();
  if (infoFor) closeInfo();
  if (taskModal) closeTask();
  reposOpen = true;
  pendingDelete = undefined;
  $('#repos').classList.remove('hidden');
  for (const t of terms.values()) t.term.blur();
  renderRepos();
  void loadRepos(false);
  clearInterval(reposTimer);
  reposTimer = window.setInterval(() => void loadRepos(false), 30_000);
  requestAnimationFrame(() => $<HTMLInputElement>('#repos-filter').focus());
}
function closeRepos() {
  if (!reposOpen) return;
  reposOpen = false;
  clearInterval(reposTimer);
  $('#repos').classList.add('hidden');
  render();
  if (showFull()) applyCursor(); else showActive();
}
function renderRepos() {
  const s = reposData;
  const q = $<HTMLInputElement>('#repos-filter').value.trim().toLowerCase();
  const when = s?.at ? `mis à jour ${since(new Date(s.at).toISOString())}` : '';
  $('#repos-state').innerHTML = [profile && `<b>${esc(profile)}</b>`, when, s?.loading ? '<span class="busy">mise à jour…</span>' : ''].filter(Boolean).join(' · ');
  const body = $('#repos-body');
  if (!s || (!s.repos.length && s.loading)) { body.innerHTML = '<div class="empty">Chargement des dépôts…</div>'; return; }
  const match = (r: RepoInfo) => !q || [r.name, r.place ?? '', ...r.prs.map(p => `${p.title} #${p.id} ${p.author}`), ...r.pipelines.map(p => p.name)].some(x => x.toLowerCase().includes(q));
  const list = s.repos.filter(match);
  const errors = s.errors.map(e => `<div class="err">${esc(e)}</div>`).join('');
  body.innerHTML = errors + (list.length ? list.map(r => {
    const failed = r.pipelines.filter(p => p.status === 'failed').length;
    const mineN = r.prs.filter(p => p.mine || p.review).length;
    const sum = [r.prs.length && `${r.prs.length}${r.prsMore ? '+' : ''} PR`, mineN && `${mineN} pour toi`, failed && `${failed} en échec`].filter(Boolean).join(' · ');
    const tracked = r.host === 'github' || r.host === 'azure';
    const open = reposUnfolded.has(r.path);
    const forMe = r.prs.filter(p => p.mine || p.review), others = r.prs.filter(p => !p.mine && !p.review);
    const shownPrs = open ? r.prs : [...forMe, ...others.slice(0, FOLD_PRS)];
    // A failed or running pipeline is never folded away.
    const shownPipes = open ? r.pipelines : r.pipelines.filter((p, n) => n < FOLD_PIPES || p.status === 'failed' || p.status === 'running');
    const hidden = r.prs.length - shownPrs.length + r.pipelines.length - shownPipes.length;
    const more = (n: number, what: 'PR' | 'pipeline') => (n > 0
      ? `<div class="more" data-unfold="${esc(r.path)}">… ${n} autre${n > 1 ? 's' : ''} ${what}${n > 1 && what === 'pipeline' ? 's' : ''}${r.prsMore && what === 'PR' ? ' (et plus sur la page des PR)' : ''}</div>` : '');
    const prs = shownPrs.map(p => `<div class="pr${p.mine ? ' mine' : p.review ? ' review' : ''}" data-url="${esc(p.url)}" title="${esc(p.url)}">`
      + (p.mine ? '<span class="tag">toi</span>' : p.review ? '<span class="tag">relecture</span>' : '')
      + `<b>#${p.id}</b> ${esc(p.title)}${p.draft ? ' <span class="draft">(brouillon)</span>' : ''}`
      + ` <span class="meta">· ${esc(p.author)}${p.source ? ` · ${esc(p.source)} → ${esc(p.target ?? '')}` : ''} · ${since(p.created)}</span></div>`).join('');
    const pipes = shownPipes.map(p => `<div class="pipe ${p.status}" data-url="${esc(p.runUrl ?? p.url ?? '')}" title="Dernière exécution">`
      + `<span class="ic">${PIPE[p.status][0]}</span> ${esc(p.name)} <span class="meta">${[PIPE[p.status][1] || p.note, p.branch, since(p.at)].filter(Boolean).map(x => `· ${esc(String(x))}`).join(' ')}</span>`
      + `${p.url ? ` ${link(p.url, 'pipeline', 'def')}` : ''}</div>`).join('');
    const shut = !q && reposCollapsed.has(r.path);
    const title = `<div class="rtitle" data-collapse="${esc(r.path)}"${q ? '' : ` title="${shut ? 'Déplier' : 'Replier'}"`}><span class="caret">${shut ? '▸' : '▾'}</span><b>${esc(r.name)}</b>`
      + `${r.place ? `<span class="place">${esc(r.place)}</span>` : ''}${sum ? `<span class="sumup">${sum}</span>` : ''}`
      + `<span class="links">${link(r.webUrl, 'dépôt')}${link(r.prsUrl, r.host === 'gitlab' ? 'MR' : 'PR')}${link(r.pipelinesUrl, 'pipelines')}</span></div>`;
    if (shut) return `<div class="repo shut">${title}${r.error ? `<div class="err">${esc(r.error)}</div>` : ''}</div>`;
    return `<div class="repo">${title}`
      + (r.error ? `<div class="err">${esc(r.error)}</div>` : '')
      + (r.host === 'none' ? '<div class="none">Pas de remote origin</div>'
        : !tracked ? '<div class="none">Hébergeur non suivi : liens seulement</div>'
        : (r.prs.length ? `<div class="sub">PR ouvertes</div>${prs}${more(r.prs.length - shownPrs.length, 'PR')}` : '<div class="none">Aucune PR ouverte</div>')
          + (r.pipelines.length ? `<div class="sub">Pipelines (dernière exécution)</div>${pipes}${more(r.pipelines.length - shownPipes.length, 'pipeline')}` : '<div class="none">Pas d’exécution de pipeline récente</div>')
          + (open && hidden === 0 && (r.prs.length - forMe.length > FOLD_PRS || r.pipelines.length > FOLD_PIPES) ? `<div class="more" data-unfold="${esc(r.path)}">Replier</div>` : ''))
      + '</div>';
  }).join('') : `<div class="empty">${q ? 'Aucun dépôt ne correspond au filtre.' : 'Aucun projet dans ce profil.'}</div>`);
}
$('#repos').addEventListener('click', e => {
  const el = e.target as HTMLElement;
  if (el.closest('#repos-refresh')) return void loadRepos(true);
  if (el.closest('#repos-close')) return closeRepos();
  if (el.closest('#repos-fold') || el.closest('#repos-unfold')) {
    // Acts on every repo of the profile; the filter is cleared, since a filter shows repos whole.
    const all = reposData?.repos.map(r => r.path) ?? [];
    if (el.closest('#repos-fold')) all.forEach(p => reposCollapsed.add(p)); else all.forEach(p => reposCollapsed.delete(p));
    saveReposCollapsed();
    $<HTMLInputElement>('#repos-filter').value = '';
    return renderRepos();
  }
  const unfold = el.closest<HTMLElement>('[data-unfold]')?.dataset.unfold;
  if (unfold) { if (reposUnfolded.has(unfold)) reposUnfolded.delete(unfold); else reposUnfolded.add(unfold); return renderRepos(); }
  const url = el.closest<HTMLElement>('[data-url]')?.dataset.url;
  if (url) return void window.ccp.openExternal(url);
  const repo = el.closest<HTMLElement>('[data-collapse]')?.dataset.collapse;
  if (repo && !$<HTMLInputElement>('#repos-filter').value.trim()) {
    if (reposCollapsed.has(repo)) reposCollapsed.delete(repo); else reposCollapsed.add(repo);
    saveReposCollapsed();
    renderRepos();
  }
});
$('#repos-filter').addEventListener('input', () => renderRepos());
$('#open-repos').addEventListener('click', () => (reposOpen ? closeRepos() : openRepos()));

// ───────────────────────── keyboard ─────────────────────────

function cycle(d: number) {
  // Same order as the list on screen: compact list when a session is open, groups otherwise.
  const ids = showFull()
    ? groups().flatMap(g => g.rows).filter((r): r is Extract<Row, { kind: 'tab' }> => r.kind === 'tab').map(r => r.tab.id)
    : openTabs().map(t => t.id);
  if (!ids.length) return;
  const i = ids.indexOf(state.active ?? '');
  select(ids[(i + d + ids.length) % ids.length]);
}
window.addEventListener('keydown', e => {
  // The "Dépôts" view owns the keyboard (its filter field); Échap or Ctrl+Shift+G closes it, F5 refreshes.
  if (reposOpen) {
    if (e.key === 'Escape' || (e.ctrlKey && e.shiftKey && e.code === 'KeyG')) { e.preventDefault(); e.stopPropagation(); closeRepos(); }
    else if (e.key === 'F5') { e.preventDefault(); e.stopPropagation(); void loadRepos(true); }
    return;
  }
  // The settings sheet owns the keyboard (Tab, arrows, space); Échap or Ctrl+, closes it.
  if (settingsOpen) { if (e.key === 'Escape' || isSettingsKey(e)) { e.preventDefault(); e.stopPropagation(); closeSettings(); } return; }
  // The session sheet owns the keyboard: keys go to its name field, Échap closes it.
  if (infoFor) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeInfo(); } return; }
  if (runnerFocus && !browsing && !taskModal && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault(); e.stopPropagation();
    const items = runnerItems();
    const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -1e6, End: 1e6 } as Record<string, number>)[e.key];
    if (step && items.length) {
      const i = Math.max(0, items.indexOf(runnerSel ?? ''));
      runnerSel = items[Math.max(0, Math.min(items.length - 1, i + step))];
      return renderRunner();
    }
    if (e.key === 'Escape') { if (runnerOpen) { runnerOpen = undefined; renderRunner(); return void requestAnimationFrame(fitActive); } return setRunnerFocus(false); }
    if (!runnerSel) return;
    const [kind, ...rest] = runnerSel.split(':'); const id = rest.join(':');
    const run = state.runs?.find(r => r.id === id);
    const alive = run && run.status !== 'stopped' && run.status !== 'failed';
    if (e.key === 'Enter' || e.key === ' ') return runnerAct(kind === 'run' ? 'logs' : alive ? 'logs' : 'start', id);
    if (!run) return;
    const k = e.key.toLowerCase();
    if (k === 's' && alive) return runnerAct('stop', id);
    if (k === 'r') return runnerAct('restart', id);
    if (k === 't' || k === 'l') return runnerAct('terminal', id);
    if (k === 'o') return runnerAct('browser', id);
    if ((e.key === 'Delete' || e.key === 'Backspace') && !alive) return runnerAct('remove', id);
    return;
  }
  if (toolsFocus && !browsing && !taskModal && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault(); e.stopPropagation();
    const step = ({ ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: -1e6, End: 1e6 } as Record<string, number>)[e.key];
    if (step) return moveTool(step);
    if (e.key === 'Enter' || e.key === ' ') { toolOpen = toolOpen === toolSel ? undefined : toolSel; renderTools(activeTab()); return void requestAnimationFrame(fitActive); }
    if (e.key === 'ArrowRight') { toolOpen = toolSel; renderTools(activeTab()); return void requestAnimationFrame(fitActive); }
    if (e.key === 'ArrowLeft' && toolOpen) { toolOpen = undefined; renderTools(activeTab()); return void requestAnimationFrame(fitActive); }
    if (e.key === 'Escape') { if (toolOpen) { toolOpen = undefined; renderTools(activeTab()); return void requestAnimationFrame(fitActive); } return setToolsFocus(false); }
    return;
  }
  if (listHasKeys() && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const stop = () => { e.preventDefault(); e.stopPropagation(); }; // never reaches the terminal
    const step = ({ ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: -1e6, End: 1e6 } as Record<string, number>)[e.key];
    if (step && !e.shiftKey) { stop(); return moveCursor(step); }
    const cur = listRows().find(r => rowKey(r) === listSel);
    if (e.key === 'ArrowLeft') { // fold the group, from its header or from one of its rows
      stop();
      const head = cur?.dataset.group ? cur : cur && headerOf(cur);
      if (head?.dataset.group) { listSel = rowKey(head); toggleGroup(head.dataset.group, false); applyCursor(true); }
      return;
    }
    if (e.key === 'ArrowRight' && cur?.dataset.group) {
      stop();
      if (collapsed.has(cur.dataset.group)) toggleGroup(cur.dataset.group, true); else moveCursor(1);
      return;
    }
    if (e.key === 'Enter' || e.key === 'ArrowRight') { stop(); return cur ? activateRow(cur) : undefined; }
    if (e.key === 'Tab') { stop(); setGroupBy(state.groupBy === 'state' ? 'project' : 'state'); listSel = undefined; return render(); }
    if (e.key === 'Escape') {
      stop();
      if (pendingDelete) { pendingDelete = undefined; return render(); }
      if (state.active && browsing) setBrowsing(false);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { stop(); if (listSel && /^[ts]:/.test(listSel)) void requestDelete(listSel); return; }
    if ((e.key === 'i' || e.key === 'F2') && !e.shiftKey) { stop(); if (listSel && /^[ts]:/.test(listSel)) void openInfo(listSel); return; }
    if (e.key === '-') { stop(); return foldAll(true); }
    if (e.key === '+') { stop(); return foldAll(false); }
    if (browsing) { stop(); return; } // other keys: nothing, and nothing typed into a hidden prompt
  }
  if (!isAppShortcut(e)) return;
  e.preventDefault();
  const z = zoomStep(e);
  if (z !== undefined) return applyZoom(z);
  if (isSettingsKey(e)) return openSettings();
  if (e.code === 'KeyD') return nextPreset();
  if (e.code === 'KeyG') return openRepos();
  if (e.key === 'F2') { if (state.active) void openInfo(`t:${state.active}`); return; }
  if (e.code === 'Tab') return cycle(e.shiftKey ? -1 : 1);
  if (e.code === 'ArrowUp') return cycle(-1);
  if (e.code === 'ArrowDown') return cycle(1);
  if (e.code === 'KeyN') return taskModal ? closeTask() : openTask();
  if (e.code === 'KeyW' && state.active) return window.ccp.closeTab(state.active);
  if (e.code === 'KeyL') return toggleList();
  if (e.code === 'KeyA') return setBrowsing(!browsing);
  if (e.code === 'KeyO') return switchProfile();
  if ((e.code === 'KeyR' && zoneOf('runner') === 'hidden') || (e.code === 'KeyT' && zoneOf('tools') === 'hidden'))
    return notice(`Panneau ${e.code === 'KeyR' ? 'RUNNER' : 'Outils'} masqué : Ctrl+, pour l'afficher`);
  if (e.code === 'KeyR') return !showFull() && runnerItems().length ? setRunnerFocus(!runnerFocus) : notice('Rien à lancer dans ce projet');
  if (e.code === 'KeyT') return activeTab()?.tools.length ? setToolsFocus(!toolsFocus) : notice('Aucun outil dans cette session');
  if (e.code === 'KeyX') { // the selected row in the full list, otherwise the current session; press again to confirm
    const key = showFull() && listSel && /^[ts]:/.test(listSel) ? listSel : state.active ? `t:${state.active}` : undefined;
    if (!key) return;
    if (!deleting(key)) notice('Ctrl+Shift+X à nouveau pour supprimer définitivement · Échap annule');
    return void requestDelete(key);
  }
  if (e.code === 'KeyP') { setGroupBy(state.groupBy === 'state' ? 'project' : 'state'); render(); }
}, true);
$<HTMLInputElement>('#task').addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (taskModal) return closeTask();
  (e.target as HTMLInputElement).blur(); showActive();
});
$<HTMLSelectElement>('#project').addEventListener('keydown', e => { if (e.key === 'Escape' && taskModal) { e.preventDefault(); closeTask(); } });

// ───────────────────────── main loop ─────────────────────────

let lastActive: string | undefined;
function render() {
  renderHeader(); renderList(); renderTaskBar(); renderRunner(); renderPanels(); renderStatus(); renderProjects();
  if (state.active !== lastActive) { lastActive = state.active; toolsFocus = false; toolOpen = toolSel = undefined; runnerFocus = false; runnerOpen = runnerSel = undefined; renderTools(activeTab()); showActive(); }
}
/** Terminals of closed tabs are freed. */
function dropClosedTerms() {
  const open = new Set(raw.tabs.map(t => t.id));
  for (const [id, t] of terms) if (!open.has(id)) { t.term.dispose(); t.el.remove(); terms.delete(id); }
}
window.ccp.onState(s => { raw = s; dropClosedTerms(); applyProfile(); render(); });
applyZoom();
applyUi();
window.ccp.init().then(s => { raw = s; applyProfile(); render(); });
setInterval(() => { // spinner + ages
  tick++;
  document.querySelectorAll<HTMLElement>('[data-spin="1"]').forEach(el => { el.textContent = SPIN[tick % SPIN.length]; });
}, 120);
setInterval(() => renderList(), 30_000);
