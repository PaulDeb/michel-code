import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, resolve } from 'node:path';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';

export type Repo = { name: string; path: string };

export type Config = {
  /** Explicit repos used as session bases. */
  repos: Repo[];
  /** Folders scanned (1 level deep) for git repos, e.g. ~/dev */
  repoRoots: string[];
  model?: string;
  permissionMode: PermissionMode;
  /** Tools auto-allowed without prompting (read-only by default). */
  autoAllow: string[];
  /** Mouse wheel scrolls the chat. Text selection then needs Shift+drag. */
  mouse: boolean;
  /** Existing Claude Code sessions listed at startup (0 = none). */
  recentSessions: number;
  /** Max rows of the session list (it scrolls around the active one). */
  sessionRows: number;
  /** Agents view grouping at startup. */
  agentsGroupBy?: 'state' | 'project';
  /** Michel Code (desktop): also show your own status line inside the terminal (default: app bar only). */
  terminalStatusLine?: boolean;
  /** Michel Code: turn off Claude Code's agent view (← on an empty prompt, /bg…) in its sessions. Default true. */
  blockAgentView?: boolean;
  /** Michel Code: keys never sent to Claude Code, e.g. ["ctrl+z", "alt+left"]. Default ["ctrl+z"]. */
  blockedKeys?: string[];
  /**
   * Michel Code: profiles with their own project folders, e.g.
   * { "Pro": { "repoRoots": ["~/source/repos"] }, "Perso": { "repoRoots": ["~/Documents/perso"] } }.
   * When set, the top-level repos/repoRoots are not used. Same Claude account and settings for all.
   */
  profiles?: Record<string, Profile>;
  /** Profile shown at first launch (default: the first one). */
  defaultProfile?: string;
};

export type Profile = { repos?: Repo[]; repoRoots?: string[] };

const CONFIG_PATH = join(homedir(), '.config', 'cc-portrait', 'config.json');

export const expand = (p: string) => resolve(p.replace(/^~(?=$|[\\/])/, homedir()));

export function loadConfig(): Config {
  const defaults: Config = {
    repos: [],
    repoRoots: ['~/dev', '~/code', '~/projects'],
    permissionMode: 'default',
    autoAllow: ['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'WebSearch', 'WebFetch'],
    mouse: true,
    recentSessions: 8,
    sessionRows: 8,
  };
  if (!existsSync(CONFIG_PATH)) return defaults;
  try {
    return { ...defaults, ...JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) };
  } catch (e) {
    console.error(`config invalide (${CONFIG_PATH}):`, e);
    return defaults;
  }
}

export function discoverRepos(cfg: Config): Repo[] {
  const seen = new Map<string, Repo>();
  for (const r of cfg.repos) seen.set(expand(r.path), { name: r.name, path: expand(r.path) });
  for (const root of cfg.repoRoots.map(expand)) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      const p = join(root, entry);
      try {
        if (statSync(p).isDirectory() && existsSync(join(p, '.git')) && !seen.has(p))
          seen.set(p, { name: basename(p), path: p });
      } catch { /* ignore unreadable entries */ }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export { CONFIG_PATH };
