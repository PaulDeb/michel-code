import type { SessionStatus } from '../core/session.js';

export const theme = {
  accent: '#d97757',
  dim: 'gray',
  ok: 'green',
  warn: 'yellow',
  err: 'red',
  user: 'cyan',
  border: '#555555',
  code: '#b1b9f9',
  rule: '#444444',
  agent: '#6fa8dc',
  perm: '#b1b9f9',
};

export const statusIcon: Record<SessionStatus, { icon: string; color: string }> = {
  dormant: { icon: '○', color: 'gray' },
  starting: { icon: '◌', color: 'gray' },
  idle: { icon: '●', color: 'green' },
  running: { icon: '◐', color: 'yellow' },
  waiting: { icon: '◆', color: 'magenta' },
  closed: { icon: '○', color: 'gray' },
  error: { icon: '✕', color: 'red' },
};

export function bar(pct: number, width: number) {
  const filled = Math.round((pct / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

export function pctColor(pct: number) {
  return pct > 85 ? theme.err : pct > 60 ? theme.warn : theme.ok;
}

/** Always 2 decimals so costs line up in columns. */
export const fmtCost = (n: number) => `$${n.toFixed(2)}`;
export const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));
export const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s);
export const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}j`;
};

/** Spinner frames used by the CLI. */
export const SPINNER = ['·', '✢', '*', '✶', '✻', '✽', '✻', '✶', '*', '✢'];

export const MODE_LABEL: Record<string, { text: string; color: string } | undefined> = {
  acceptEdits: { text: '⏵⏵ accept edits on', color: '#af87ff' },
  plan: { text: '‖ plan mode on', color: '#48968c' },
  bypassPermissions: { text: '⏵⏵ bypass permissions on', color: 'red' },
};

/** Gruvbox Material, as in Paul's terminal statusline. */
export const gb = {
  fg: '#d4be98',
  grey: '#6a5f4c',
  yellow: '#d8a657',
  aqua: '#7daea3',
  green: '#89b482',
  lime: '#a9b665',
  purple: '#d3869b',
  red: '#ea6962',
  orange: '#e78a4e',
};

/** "claude-opus-5-5" → "Opus 5.5", "claude-sonnet-4-5-20250929" → "Sonnet 4.5". */
export function modelLabel(id?: string) {
  if (!id) return '…';
  const parts = id.replace(/^claude-/, '').replace(/\[.*\]$/, '').split('-').filter(p => !/^\d{8}$/.test(p));
  const words = parts.filter(p => !/^\d+$/.test(p)).map(w => w[0].toUpperCase() + w.slice(1));
  const version = parts.filter(p => /^\d+$/.test(p)).join('.');
  return [words.join(' '), version].filter(Boolean).join(' ');
}

/** "3h 12m", "45m", "2j 4h". */
export function fmtDuration(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}j ${h % 24}h`;
}
