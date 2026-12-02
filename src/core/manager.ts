import { EventEmitter } from 'node:events';
import { listSessions, type SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { existsSync } from 'node:fs';
import { Session, type PlanUsage } from './session.js';
import type { Config } from './config.js';

/** Holds every live session and which one is in front. */
export class SessionManager extends EventEmitter {
  sessions: Session[] = [];
  activeIndex = 0;
  planUsage?: PlanUsage;

  constructor(readonly cfg: Config) { super(); }

  get active(): Session | undefined { return this.sessions[this.activeIndex]; }

  /** Demo / tests: sessions are created offline and answered by this function. */
  simulate?: (s: Session, text: string) => void;

  add(s: Session, focus = true) {
    if (this.simulate) s.simulate = this.simulate;
    s.on('change', () => this.emit('change'));
    s.on('attention', (x: Session) => this.emit('attention', x));
    s.on('usage', (u: PlanUsage) => { this.planUsage = u; this.emit('change'); });
    this.sessions.push(s);
    if (focus) this.focus(this.sessions.length - 1);
    return s;
  }

  /**
   * Lists the most recent existing Claude Code sessions (terminal or SDK) as
   * dormant entries: their history shows on focus, the engine starts on the
   * first message. Sessions whose folder no longer exists are skipped.
   */
  async loadExisting(limit: number) {
    let infos: SDKSessionInfo[] = [];
    try { infos = await listSessions({ limit: limit * 3 }); } catch { return; }
    const known = new Set(this.sessions.map(s => s.sessionId));
    const fresh = infos
      .filter(i => !i.archived && i.cwd && existsSync(i.cwd) && !known.has(i.sessionId))
      .sort((a, b) => b.lastModified - a.lastModified)
      .slice(0, limit);
    for (const info of fresh) this.add(new Session(info.cwd!, this.cfg, { existing: info }), false);
    if (this.sessions.length && !this.active?.hydrated) this.focus(this.activeIndex);
    this.emit('change');
  }

  create(cwd: string) { return this.add(new Session(cwd, this.cfg, { offline: !!this.simulate })); }

  /** Bring a past session (from the history picker) into the list; it starts on the first message. */
  resume(info: SDKSessionInfo) {
    const existing = this.sessions.findIndex(s => s.sessionId === info.sessionId);
    if (existing >= 0) return this.focus(existing);
    return this.add(new Session(info.cwd ?? process.cwd(), this.cfg, { existing: info }));
  }

  focus(i: number) {
    if (!this.sessions.length) return;
    this.activeIndex = (i + this.sessions.length) % this.sessions.length;
    const s = this.sessions[this.activeIndex];
    s.unread = false;
    if (s.status === 'dormant' && !s.hydrated) void s.hydrate();
    this.emit('change');
  }

  next() { this.focus(this.activeIndex + 1); }
  prev() { this.focus(this.activeIndex - 1); }

  /** Jump to the next session that needs a decision or has finished. */
  nextAttention() {
    const n = this.sessions.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.activeIndex + k) % n;
      const s = this.sessions[i];
      if (s.pending.length || s.unread) return this.focus(i);
    }
  }

  /** Removes a session from the list (its transcript is kept on disk). */
  remove(target: Session) {
    const i = this.sessions.indexOf(target);
    if (i < 0) return;
    target.close();
    this.sessions.splice(i, 1);
    if (this.activeIndex >= this.sessions.length) this.activeIndex = Math.max(0, this.sessions.length - 1);
    this.emit('change');
  }

  /** Agents view: starts a new session in `cwd` with `prompt`, in the background. */
  dispatch(cwd: string, prompt: string) {
    const title = prompt.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ');
    const s = this.add(new Session(cwd, this.cfg, { title: title.length > 40 ? title.slice(0, 39) + '…' : title, offline: !!this.simulate }), false);
    s.send(prompt);
    return s;
  }

  closeActive() {
    const s = this.active;
    if (!s) return;
    s.close();
    this.sessions.splice(this.activeIndex, 1);
    this.focus(Math.min(this.activeIndex, this.sessions.length - 1));
    this.emit('change');
  }

  async history(dir?: string, limit = 200) {
    return (await listSessions({ dir, limit })).filter(i => !i.archived);
  }

  get liveCount() { return this.sessions.filter(s => s.status !== 'dormant').length; }
}
