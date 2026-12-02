/**
 * Offline demo: fake sessions fed with synthetic SDK messages, so the layout
 * can be tweaked without spending tokens.  `npm run demo`
 */
import React from 'react';
import { join } from 'node:path';
import { render } from 'ink';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { loadConfig } from './core/config.js';
import { SessionManager } from './core/manager.js';
import { Session } from './core/session.js';
import { App } from './ui/App.js';
import { RunManager } from './core/runner.js';
import { mouseAwareStdin, emitMouse, MOUSE_ON, MOUSE_OFF } from './core/mouse.js';

const cfg = loadConfig();
const mgr = new SessionManager(cfg);
// Offline: new tasks and replies get a canned answer after a short "work" time.
mgr.simulate = (s, text) => {
  setTimeout(() => s.handle({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: `sim-${Date.now()}`, name: 'Read', input: { file_path: 'README.md' } }] } } as unknown as SDKMessage), 600);
  setTimeout(() => {
    s.handle({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `(démo) Bien reçu : « ${text} ». Rien n'est envoyé à Claude dans la démo.` }] } } as unknown as SDKMessage);
    s.handle({ type: 'result', subtype: 'success', session_id: 'demo', total_cost_usd: s.costUsd + 0.02, num_turns: 1, modelUsage: {} } as unknown as SDKMessage);
  }, 2500);
};
const fake = (cwd: string, title: string) => mgr.add(new Session(cwd, cfg, { offline: true, title }));
const m = (x: unknown) => x as SDKMessage;
const init = (s: Session, model: string) => s.handle(m({ type: 'system', subtype: 'init', session_id: 'x', model, permissionMode: 'default' }));
const tool = (id: string, name: string, input: object, parent: string | null = null) =>
  m({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, content = '', err = false) =>
  m({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content }] } });
const say = (text: string, tokens = 0) =>
  m({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }], usage: tokens ? { input_tokens: 0, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0, output_tokens: 0 } : undefined } });

const a = fake(join(process.cwd(), 'Shop.Auth'), 'shop-cloud-migration-readiness');
a.git = { branch: 'dev', ahead: 1, behind: 0, staged: 0, modified: 3, untracked: 1, root: 'ShopCloud' };
mgr.planUsage = { pct: 16, resetsAt: Date.now() + (3 * 60 + 12) * 60_000 };
init(a, 'claude-opus-5-5');
a.lines.push({ kind: 'user', text: 'Refactore le module auth pour utiliser des refresh tokens, avec tests.' });
a.handle(say('Je commence par explorer le module auth et planifier le travail.'));
a.handle(tool('t1', 'TodoWrite', { todos: [
  { content: 'Explorer src/auth', status: 'completed' },
  { content: 'Ajouter le stockage des refresh tokens', status: 'in_progress', activeForm: 'Ajout du stockage des refresh tokens' },
  { content: 'Mettre à jour le middleware', status: 'pending' },
  { content: 'Écrire les tests', status: 'pending' },
] }));
a.handle(result('t1'));
a.handle(tool('t2', 'Grep', { pattern: 'issueToken', path: 'src/' })); a.handle(result('t2', 'src/auth/tokens.ts:12\nsrc/auth/login.ts:40\nsrc/api/session.ts:8'));
a.handle(tool('t3', 'Read', { file_path: 'src/auth/tokens.ts' })); a.handle(result('t3', Array.from({ length: 87 }, (_, i) => `l${i}`).join('\n')));
a.handle(tool('t4', 'Agent', { description: 'Cartographier les usages du middleware', subagent_type: 'Explore' }));
a.handle(m({ type: 'system', subtype: 'task_started', task_id: 'k1', description: 'Cartographier les usages du middleware', subagent_type: 'Explore' }));
a.handle(tool('t5', 'Grep', { pattern: 'requireAuth' }, 't4'));
a.handle(tool('t6', 'Edit', { file_path: 'src/auth/tokens.ts' })); a.handle(result('t6'));
a.handle(tool('t7', 'Write', { file_path: 'src/auth/refresh-store.ts' })); a.handle(result('t7'));
a.handle(say("Le stockage est en place.\n\n- `refresh-store.ts` persiste les tokens **hashés**\n- rotation à chaque usage\n\nJe lance maintenant les tests existants pour vérifier que rien n'a cassé.", 92_400));
a.handle(tool('t8', 'Bash', { command: 'npm test -- src/auth' }));
a.costUsd = 0.842; a.turns = 14;
// A real permission request: answering it in the UI plays the rest of the turn.
a.turnStart = Date.now() - 41_000; a.turnOutTokens = 3200;
(a as unknown as { askPermission: (...x: unknown[]) => Promise<{ behavior: string }> })
  .askPermission('Bash', { command: 'npm test -- src/auth', description: 'Lance les tests du module auth' }, undefined, new AbortController().signal)
  .then(r => {
    if (r.behavior !== 'allow') { a.handle(result('t8', 'Refusé par l’utilisateur', true)); a.turnStart = undefined; a.status = 'idle'; return; }
    setTimeout(() => {
      a.handle(result('t8', 'PASS src/auth/tokens.test.ts\nPASS src/auth/refresh-store.test.ts\nTests: 12 passed'));
      a.todos = a.todos.map((t, i) => (i === 1 ? { ...t, status: 'completed' } : i === 2 ? { ...t, status: 'in_progress', activeForm: 'Mise à jour du middleware' } : t));
      a.handle(say('Les **12 tests** passent. Je passe au middleware : `requireAuth` doit accepter un refresh token expiré pour en émettre un nouveau.', 98_100));
      a.handle(tool('t9', 'Edit', { file_path: 'src/auth/middleware.ts' }));
    }, 1500);
    setTimeout(() => a.handle(result('t9', 'ok')), 3000);
  });

const b = fake(join(process.cwd(), 'Shop.Web'), 'fix-ci-flaky');
b.git = { branch: 'fix/e2e-flaky', ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, root: 'Shop.Web' };
init(b, 'claude-sonnet-5'); b.costUsd = 0.21; b.contextTokens = 41_000; b.status = 'running';
b.lines.push({ kind: 'user', text: 'Le job e2e de la CI échoue une fois sur trois, trouve pourquoi.' });
b.handle(tool('b1', 'Bash', { command: 'gh run list --workflow e2e --limit 20' }));
b.handle(result('b1', 'failure  e2e  #812\nsuccess  e2e  #811\nfailure  e2e  #809'));
b.handle(say('Les échecs touchent tous `checkout.spec.ts`. Je regarde les logs du run **#812**.'));
b.handle(tool('b2', 'Bash', { command: 'gh run view 812 --log-failed' }));
b.permissionMode = 'acceptEdits';
b.turnStart = Date.now() - 23_000; b.turnOutTokens = 1840;
const c = fake(join(process.cwd(), 'Shop.Api'), 'doc-api-v2');
c.git = { branch: 'main', ahead: 0, behind: 0, staged: 2, modified: 0, untracked: 0, root: 'Shop.Api' };
init(c, 'claude-opus-5-5'); c.costUsd = 1.94; c.contextTokens = 171_000; c.status = 'idle'; c.unread = true;
c.lines.push({ kind: 'user', text: 'Rédige la doc de l’API v2 à partir des routes existantes.' });
c.handle(tool('c1', 'Glob', { pattern: 'src/routes/**/*.ts' })); c.handle(result('c1', 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn'));
c.handle(tool('c2', 'Write', { file_path: 'docs/api-v2.md' })); c.handle(result('c2', 'ok'));
c.handle(say('## Doc API v2 prête\n\n`docs/api-v2.md` couvre **14 routes** :\n- auth (4)\n- users (6)\n- billing (4)\n\nLe contexte approche de la limite : pense à `/compact` avant la suite.', 171_000));
c.status = 'idle'; c.unread = true;

// Ages, a pinned session and a few existing (asleep) sessions, for the agents view.
a.createdAt = Date.now() - 14 * 60_000;
b.createdAt = Date.now() - 2 * 3600_000;
c.createdAt = Date.now() - 26 * 3600_000;
c.pinned = true;
const asleep = (repo: string, title: string, prompt: string, hoursAgo: number, answer: string) => {
  const t = Date.now() - hoursAgo * 3600_000;
  const s = mgr.add(new Session(join(process.cwd(), repo), cfg, { offline: true, existing: { sessionId: `demo-${repo}-${hoursAgo}`, summary: title, firstPrompt: prompt, lastModified: t, createdAt: t - 40 * 60_000, cwd: repo } }), false);
  s.hydrated = true; // no transcript on disk in the demo
  s.lines.push({ kind: 'user', text: prompt }, { kind: 'assistant', text: answer });
  return s;
};
asleep('Shop.Auth', 'migration-postgres-17', 'Migre la base vers PostgreSQL 17', 5, 'Migration terminée : les **12 migrations** passent les tests.');
asleep('Shop.Web', 'perf-dashboard', 'Pourquoi le dashboard met 4 s à charger ?', 27, 'Deux requêtes N+1 corrigées : chargement à **800 ms**.');
asleep('Shop.Api', 'rate-limiting', 'Ajoute du rate limiting sur /orders', 50, 'Rate limiting en place (100 req/min par client).');
mgr.focus(0);
export const demoRuns = new RunManager();
export const demoMgr = mgr;
export const demoSessions = { a, b, c };
// Known projects: the three with sessions, plus two without any session yet.
export const demoRepos = ['Shop.Auth', 'Shop.Web', 'Shop.Api', 'Shop.Mobile', 'Shop.Infra'].map(name => ({ name, path: join(process.cwd(), name) }));
export const demoElement = (size?: { columns: number; rows: number }) => <App mgr={mgr} runs={demoRuns} repos={demoRepos} fixedSize={size} />;

// `npm run demo` (DEMO_SIZE=72x60 to force a size)
if (/demo\.(tsx|js)$/.test(process.argv[1] ?? '')) {
  const sz = process.env.DEMO_SIZE?.split('x').map(Number);
  const mouse = process.stdin.isTTY;
  if (mouse) process.stdout.write(MOUSE_ON);
  const app = render(demoElement(sz ? { columns: sz[0], rows: sz[1] } : undefined), {
    stdin: (mouse ? mouseAwareStdin(emitMouse) : process.stdin) as NodeJS.ReadStream,
  });
  app.waitUntilExit().finally(() => { if (mouse) process.stdout.write(MOUSE_OFF); process.exit(0); });
}
