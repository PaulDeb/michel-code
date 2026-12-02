import { EventEmitter } from 'node:events';
import { basename } from 'node:path';
import {
  query,
  getSessionMessages,
  type SDKSessionInfo,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type PermissionResult,
  type PermissionUpdate,
} from '@anthropic-ai/claude-agent-sdk';
import type { Config } from './config.js';
import { readGit, type GitInfo } from './git.js';
import { fromTranscript } from './transcript.js';

export type ChatLine =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; agent?: string }
  | { kind: 'tool'; id: string; name: string; summary: string; status: 'running' | 'ok' | 'error'; agent?: string; result?: string }
  | { kind: 'info'; text: string }
  | { kind: 'error'; text: string };

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string };

export type Agent = {
  id: string;
  description: string;
  type?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'pending' | 'killed' | 'paused';
  tokens?: number;
  toolUses?: number;
};

export type PendingPermission = {
  toolName: string;
  input: Record<string, unknown>;
  summary: string;
  suggestions?: PermissionUpdate[];
  resolve: (r: PermissionResult) => void;
};

/** Plan rate-limit window (claude.ai subscriptions). */
export type PlanUsage = { pct: number; resetsAt?: number };

/** 'dormant' = an existing Claude Code session, listed but not started (no process). */
export type SessionStatus = 'dormant' | 'starting' | 'idle' | 'running' | 'waiting' | 'closed' | 'error';

/** Short human summary of a tool call, used in the feed and permission prompt. */
export function summarizeTool(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (name) {
    case 'Bash': return s('command').split('\n')[0];
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return s('file_path') || s('notebook_path');
    case 'Glob': case 'Grep': return s('pattern') + (s('path') ? ` in ${s('path')}` : '');
    case 'WebFetch': return s('url');
    case 'WebSearch': return s('query');
    case 'Task': case 'Agent': return s('description');
    case 'TodoWrite': return `${(input.todos as unknown[] | undefined)?.length ?? 0} todos`;
    default: return JSON.stringify(input).slice(0, 80);
  }
}

/** One-line result under a tool call, like the CLI's "⎿" line. */
export function summarizeResult(name: string, content: unknown, isError: boolean): string {
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map(c => (c && typeof c === 'object' && 'text' in c ? String(c.text) : '')).join('\n')
    : '';
  const lines = text.split('\n').filter(l => l.trim());
  if (isError) return lines[0] ?? 'Erreur';
  switch (name) {
    case 'Read': return `${lines.length} lignes lues`;
    case 'Glob': return `${lines.length} fichiers trouvés`;
    case 'Grep': return lines.length ? `${lines.length} résultats` : 'Aucun résultat';
    case 'Edit': case 'MultiEdit': case 'Write': return 'Fichier mis à jour';
    case 'TodoWrite': return 'Tâches mises à jour';
  }
  if (!lines.length) return '(aucune sortie)';
  return lines.length > 1 ? `${lines[0]} … +${lines.length - 1} lignes` : lines[0];
}

/** "Always allow" scope: per command name for Bash (like the CLI), per tool otherwise. */
export function allowKey(toolName: string, input: Record<string, unknown>) {
  return toolName === 'Bash' ? `Bash:${String(input.command ?? '').trim().split(/\s+/)[0]}` : toolName;
}

/** Title shown for an existing session: its custom title, else its summary or first prompt. */
export function sessionTitle(i: SDKSessionInfo) {
  return (i.customTitle || i.summary || i.firstPrompt || i.sessionId).replace(/\s+/g, ' ').trim();
}

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** Async queue used as the streaming input of query(). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = [];
  private done = false;
  push(text: string) {
    const msg = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null } as SDKUserMessage;
    const w = this.waiters.shift();
    if (w) w({ value: msg, done: false }); else this.items.push(msg);
  }
  close() { this.done = true; this.waiters.forEach(w => w({ value: undefined, done: true })); }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) return Promise.resolve({ value: item, done: false });
        if (this.done) return Promise.resolve({ value: undefined, done: true });
        return new Promise(r => this.waiters.push(r));
      },
    };
  }
}

let localCounter = 0;

export class Session extends EventEmitter {
  readonly localId = `s${++localCounter}`;
  sessionId?: string;
  title: string;
  status: SessionStatus = 'starting';
  model?: string;
  permissionMode?: string;

  lines: ChatLine[] = [];
  streaming = '';                 // partial assistant text being streamed
  todos: Todo[] = [];
  agents = new Map<string, Agent>();
  files = new Map<string, number>(); // path -> edit count
  pending: PendingPermission[] = [];
  /** Permissions allowed "for this session" (tool names) via the UI. */
  sessionAllow = new Set<string>();

  /** Set while Claude works on a turn (drives the native-like spinner). */
  turnStart?: number;
  turnOutTokens = 0;

  costUsd = 0;
  contextTokens = 0;
  contextMax = 200_000;
  turns = 0;
  git: GitInfo | null = null;
  /** Chat scroll, in rows up from the bottom (0 = following the conversation). UI state. */
  scroll = 0;
  maxScroll = 0;
  /** New content arrived while the user was reading above. */
  newBelow = false;
  /** Total chat height at last render, to keep the view still when content arrives. */
  chatRows = 0;
  unread = false;
  lastActivity = Date.now();
  /** For the age column of the agents view. */
  createdAt = Date.now();
  pinned = false;
  /** Demo / tests: called instead of the engine when an offline session receives a message. */
  simulate?: (s: Session, text: string) => void;
  /** First prompt of an existing session (from the listing), shown until its history is loaded. */
  firstPrompt?: string;

  private q?: Query;
  private input = new InputQueue();
  private gitTimer?: NodeJS.Timeout;
  private agentNames = new Map<string, string>(); // tool_use_id -> agent label

  /** Existing session (from ~/.claude/projects): when it was last written. */
  lastModified?: number;
  /** Written in the last 2 minutes: probably open in another terminal. */
  openElsewhere = false;
  hydrated = false;
  private stderrTail: string[] = [];
  private offline: boolean;

  constructor(readonly cwd: string, private cfg: Config, opts: { resume?: string; title?: string; offline?: boolean; existing?: SDKSessionInfo } = {}) {
    super();
    this.offline = !!opts.offline;
    const ex = opts.existing;
    this.title = opts.title ?? (ex ? sessionTitle(ex) : basename(cwd));
    this.sessionId = opts.resume ?? ex?.sessionId;
    if (ex) {
      // Listed only: nothing runs until the user writes in it (see activate()).
      this.status = 'dormant';
      this.lastModified = ex.lastModified;
      this.lastActivity = ex.lastModified;
      this.createdAt = ex.createdAt ?? ex.lastModified;
      this.firstPrompt = ex.firstPrompt;
      this.openElsewhere = Date.now() - ex.lastModified < 2 * 60_000;
      return;
    }
    if (!opts.offline) this.start(opts.resume);
    if (opts.offline) return; // demo / tests: git info is set by hand
    this.startGit();
  }

  private startGit() {
    this.refreshGit();
    clearInterval(this.gitTimer);
    this.gitTimer = setInterval(() => this.refreshGit(), 5000);
  }

  /** Loads the transcript of an existing session into the chat (once). */
  async hydrate() {
    if (this.hydrated || !this.sessionId) return;
    this.hydrated = true;
    try {
      const t = fromTranscript(await getSessionMessages(this.sessionId, { dir: this.cwd, includeSystemMessages: true }));
      this.lines = [...t.lines, ...this.lines];
      this.todos = t.todos;
      for (const [f, n] of t.files) this.files.set(f, (this.files.get(f) ?? 0) + n);
      this.model ??= t.model;
      if (!this.contextTokens) this.contextTokens = t.contextTokens;
    } catch (e) {
      this.lines.unshift({ kind: 'error', text: `Historique illisible : ${(e as Error).message}` });
    }
    if (!this.offline) this.git = await readGit(this.cwd);
    this.emit('change');
  }

  /** Starts the engine on an existing session: resume it, or fork it if it is open elsewhere. */
  activate() {
    if (this.status !== 'dormant') return;
    this.status = 'starting';
    if (this.openElsewhere) this.lines.push({ kind: 'info', text: '— session ouverte dans un autre terminal : reprise en copie, l’original n’est pas modifié —' });
    if (!this.offline) { this.start(this.sessionId, this.openElsewhere); this.startGit(); }
    this.changed();
  }

  get repoName() { return basename(this.cwd); }
  get contextPct() { return this.contextMax ? Math.min(100, (this.contextTokens / this.contextMax) * 100) : 0; }

  private changed() { this.lastActivity = Date.now(); this.emit('change'); }

  private async refreshGit() {
    this.git = await readGit(this.cwd);
    this.emit('change');
  }

  private start(resume?: string, fork = false) {
    this.input = new InputQueue(); // fresh queue: a stopped session can be restarted
    this.q = query({
      prompt: this.input,
      options: {
        cwd: this.cwd,
        resume,
        forkSession: fork || undefined,
        model: this.cfg.model,
        permissionMode: this.cfg.permissionMode,
        includePartialMessages: true,
        // Load the same settings / CLAUDE.md / hooks as the terminal client.
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        canUseTool: (toolName, input, { suggestions, signal }) => this.askPermission(toolName, input, suggestions, signal),
        // Keep the end of the CLI's stderr to explain a failure (auth, missing binary…).
        stderr: (d: string) => { this.stderrTail.push(...d.split('\n').filter(Boolean)); this.stderrTail.splice(0, Math.max(0, this.stderrTail.length - 8)); },
      },
    });
    this.consume().catch(err => {
      this.status = 'error';
      this.turnStart = undefined;
      const tail = this.stderrTail.join('\n').trim();
      this.lines.push({ kind: 'error', text: String(err?.message ?? err) + (tail ? `\n${tail}` : '') });
      this.changed();
    });
  }

  private askPermission(toolName: string, input: Record<string, unknown>, suggestions: PermissionUpdate[] | undefined, signal: AbortSignal): Promise<PermissionResult> {
    if (this.cfg.autoAllow.includes(toolName) || this.sessionAllow.has(allowKey(toolName, input)))
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    return new Promise(resolve => {
      const p: PendingPermission = { toolName, input, suggestions, summary: summarizeTool(toolName, input), resolve };
      const done = (r: PermissionResult) => {
        this.pending = this.pending.filter(x => x !== p);
        if (!this.pending.length && this.status === 'waiting') this.status = 'running';
        this.changed();
        resolve(r);
      };
      p.resolve = done;
      signal.addEventListener('abort', () => done({ behavior: 'deny', message: 'aborted' }));
      this.pending.push(p);
      this.status = 'waiting';
      this.unread = true;
      this.changed();
      this.emit('attention', this);
    });
  }

  /** Answer the oldest pending permission request. */
  answer(choice: 'allow' | 'always' | 'deny') {
    const p = this.pending[0];
    if (!p) return;
    if (choice === 'deny')
      return p.resolve({ behavior: 'deny', interrupt: true, message: "The user doesn't want to proceed with this tool use. Wait for their instructions." });
    if (choice === 'always') {
      this.sessionAllow.add(allowKey(p.toolName, p.input));
      return p.resolve({ behavior: 'allow', updatedInput: p.input, updatedPermissions: p.suggestions });
    }
    p.resolve({ behavior: 'allow', updatedInput: p.input });
  }

  send(text: string) {
    if (this.status === 'closed') return;
    if (this.status === 'dormant') this.activate();
    this.lines.push({ kind: 'user', text });
    this.scroll = 0; // sending a message jumps back to the bottom
    this.newBelow = false;
    this.status = 'running';
    this.turnStart = Date.now();
    this.turnOutTokens = 0;
    this.input.push(text);
    this.changed();
    if (this.offline) this.simulate?.(this, text);
  }

  async interrupt() { await this.q?.interrupt().catch(() => {}); }
  async setModel(m: string) { await this.q?.setModel(m); this.model = m; this.changed(); }
  /** Shift+Tab, like the CLI: default → acceptEdits → plan → default. */
  cycleMode() {
    const order = ['default', 'acceptEdits', 'plan'] as const;
    const i = order.indexOf((this.permissionMode ?? 'default') as typeof order[number]);
    return this.setMode(order[(i + 1) % order.length]);
  }

  async setMode(m: Parameters<Query['setPermissionMode']>[0]) {
    const r = await this.q?.setPermissionMode(m);
    this.permissionMode = (r as { mode?: string } | undefined)?.mode ?? m;
    this.changed();
  }

  /**
   * Stops the engine but keeps the session in the list, asleep: its history
   * stays on screen and the next message resumes it (agents view, Ctrl+X).
   */
  stop() {
    if (this.status === 'dormant' || this.status === 'closed') return;
    this.input.close();
    this.q?.return?.(undefined);
    this.q = undefined;
    clearInterval(this.gitTimer);
    this.pending.forEach(p => p.resolve({ behavior: 'deny', message: 'session arrêtée' }));
    this.status = 'dormant';
    this.hydrated = true;      // lines already on screen
    this.openElsewhere = false;
    this.turnStart = undefined;
    this.streaming = '';
    this.lastModified = Date.now();
    this.changed();
  }

  close() {
    clearInterval(this.gitTimer);
    if (this.status === 'dormant') { this.status = 'closed'; return; }
    this.input.close();
    this.q?.return?.(undefined);
    clearInterval(this.gitTimer);
    this.status = 'closed';
    this.pending.forEach(p => p.resolve({ behavior: 'deny', message: 'session fermée' }));
    this.changed();
  }

  /** 5-hour plan window, read after each turn (shared by all sessions via the manager). */
  private async refreshPlanUsage() {
    try {
      const u = await this.q?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      const w = u?.rate_limits?.five_hour;
      if (w?.utilization != null)
        this.emit('usage', { pct: w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : undefined } satisfies PlanUsage);
    } catch { /* API key / older CLI: no plan usage */ }
  }

  private async refreshContext() {
    try {
      const u = await this.q?.getContextUsage({ detail: 'summary' });
      if (u) { this.contextTokens = u.totalTokens; this.contextMax = u.maxTokens; }
    } catch { /* older CLI: keep usage-based estimate */ }
  }

  private async consume() {
    const q = this.q!;
    for await (const m of q) this.handle(m);
    if (this.q === q && this.status !== 'dormant') { this.status = 'closed'; this.changed(); }
  }

  /** Exposed for the demo / tests: feed raw SDK messages. */
  handle(m: SDKMessage) {
    switch (m.type) {
      case 'system':
        this.handleSystem(m as Extract<SDKMessage, { type: 'system' }>);
        break;
      case 'stream_event': {
        const ev = m.event as { type: string; delta?: { type: string; text?: string } };
        if (m.parent_tool_use_id === null && ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          this.streaming += ev.delta.text ?? '';
          this.emit('change');
        }
        return;
      }
      case 'assistant': {
        this.streaming = '';
        const agent = m.parent_tool_use_id ? this.agentNames.get(m.parent_tool_use_id) ?? 'agent' : undefined;
        const usage = m.message.usage;
        if (!agent && usage) this.turnOutTokens += usage.output_tokens ?? 0;
        if (!agent && usage)
          this.contextTokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0);
        // API failures (auth, quota, network…) come back as a synthetic assistant message with `error` set.
        const apiError = !!m.error || m.message.model === '<synthetic>';
        if (apiError) this.turnStart = undefined;
        for (const block of m.message.content) {
          if (block.type === 'text' && block.text.trim()) this.lines.push(apiError ? { kind: 'error', text: block.text } : { kind: 'assistant', text: block.text, agent });
          if (block.type === 'tool_use') {
            const input = block.input as Record<string, unknown>;
            this.lines.push({ kind: 'tool', id: block.id, name: block.name, summary: summarizeTool(block.name, input), status: 'running', agent });
            if (block.name === 'TodoWrite' && Array.isArray(input.todos)) this.todos = input.todos as Todo[];
            if (FILE_TOOLS.has(block.name)) {
              const f = String(input.file_path ?? input.notebook_path ?? '');
              if (f) this.files.set(f, (this.files.get(f) ?? 0) + 1);
            }
            if (block.name === 'Task' || block.name === 'Agent')
              this.agentNames.set(block.id, String(input.subagent_type ?? input.description ?? 'agent'));
          }
        }
        break;
      }
      case 'user': {
        if ((m as { isReplay?: boolean }).isReplay) return; // already shown (sent here or loaded from the transcript)
        const content = m.message.content;
        if (Array.isArray(content))
          for (const block of content)
            if (typeof block === 'object' && block.type === 'tool_result') {
              const line = this.lines.find(l => l.kind === 'tool' && l.id === block.tool_use_id);
              if (line && line.kind === 'tool') {
                line.status = block.is_error ? 'error' : 'ok';
                line.result = summarizeResult(line.name, block.content, !!block.is_error);
              }
            }
        break;
      }
      case 'rate_limit_event': {
        const r = m.rate_limit_info;
        if (r.utilization != null && (!r.rateLimitType || r.rateLimitType === 'five_hour'))
          this.emit('usage', { pct: r.utilization <= 1 ? r.utilization * 100 : r.utilization, resetsAt: r.resetsAt ? (r.resetsAt < 1e12 ? r.resetsAt * 1000 : r.resetsAt) : undefined } satisfies PlanUsage);
        return;
      }
      case 'result': {
        this.sessionId = m.session_id;
        this.costUsd = m.total_cost_usd;
        this.turns += m.num_turns;
        const mu = Object.values(m.modelUsage ?? {})[0];
        if (mu?.contextWindow) this.contextMax = mu.contextWindow;
        if (m.subtype !== 'success') this.lines.push({ kind: 'error', text: `Fin: ${m.subtype}` });
        this.status = this.pending.length ? 'waiting' : 'idle';
        this.turnStart = undefined;
        this.unread = true;
        this.refreshContext().then(() => this.emit('change'));
        void this.refreshPlanUsage();
        this.emit('attention', this);
        break;
      }
    }
    this.changed();
  }

  private handleSystem(m: Extract<SDKMessage, { type: 'system' }>) {
    const any = m as Record<string, any>;
    switch (any.subtype) {
      case 'init':
        this.sessionId = any.session_id;
        this.model = any.model;
        this.permissionMode = any.permissionMode;
        if (this.status === 'starting') this.status = 'idle';
        break;
      case 'compact_boundary':
        this.lines.push({ kind: 'info', text: '— contexte compacté —' });
        break;
      case 'task_started':
        this.agents.set(any.task_id, { id: any.task_id, description: any.description, type: any.subagent_type ?? any.task_type, status: 'running' });
        break;
      case 'task_updated': {
        const a = this.agents.get(any.task_id);
        if (a) Object.assign(a, any.patch.status ? { status: any.patch.status } : {}, any.patch.description ? { description: any.patch.description } : {});
        break;
      }
      case 'task_notification': {
        const a: Agent = this.agents.get(any.task_id) ?? { id: any.task_id, description: any.summary, status: 'running' };
        a.status = any.status;
        a.tokens = any.usage?.total_tokens;
        a.toolUses = any.usage?.tool_uses;
        this.agents.set(a.id, a);
        break;
      }
    }
  }
}
