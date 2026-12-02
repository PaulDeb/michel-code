#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { loadConfig, discoverRepos } from './core/config.js';
import { SessionManager } from './core/manager.js';
import { App } from './ui/App.js';
import { RunManager } from './core/runner.js';
import { mouseAwareStdin, emitMouse, MOUSE_ON, MOUSE_OFF } from './core/mouse.js';

const cfg = loadConfig();
const repos = discoverRepos(cfg);
const mgr = new SessionManager(cfg);
const runs = new RunManager();

// Existing Claude Code sessions (terminal or SDK), listed but not started.
await mgr.loadExisting(cfg.recentSessions);

// `ccp .` or `ccp <path>` opens a new session right away.
const arg = process.argv[2];
if (arg) mgr.create(arg === '.' ? process.cwd() : arg);

// Alternate screen buffer: full-screen app, terminal restored on exit.
process.stdout.write('\x1b[?1049h' + (cfg.mouse ? MOUSE_ON : ''));
const stdin = cfg.mouse && process.stdin.isTTY ? mouseAwareStdin(emitMouse) : process.stdin;
const app = render(<App mgr={mgr} runs={runs} repos={repos} startView={arg ? 'session' : 'agents'} />, { exitOnCtrlC: true, stdin: stdin as NodeJS.ReadStream });
// Even on a crash, give the terminal back (mouse mode would otherwise stay on).
process.on('exit', () => process.stdout.write(MOUSE_OFF + '\x1b[?1049l'));
app.waitUntilExit().finally(async () => {
  mgr.sessions.forEach(s => s.close());
  await Promise.race([runs.stopAll(), new Promise(r => setTimeout(r, 6000))]); // no orphan dotnet apps
  process.stdout.write(MOUSE_OFF + '\x1b[?1049l');
  process.exit(0);
});
