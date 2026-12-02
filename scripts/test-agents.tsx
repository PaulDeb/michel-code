/** Agents view tests, on the offline demo sessions: `npx tsx scripts/test-agents.tsx` */
import React from 'react';
import { render } from 'ink-testing-library';
import { demoMgr, demoRuns, demoSessions, demoRepos } from '../src/demo.js';
import { App } from '../src/ui/App.js';
import { agentState } from '../src/ui/agents.js';

let fails = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++; };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const W = 80, H = 50;
const { lastFrame, stdin } = render(<App mgr={demoMgr} runs={demoRuns} repos={demoRepos} fixedSize={{ columns: W, rows: H }} />);
const f = () => lastFrame() ?? '';
// Selected row, without its (animated) state icon.
const sel = () => (f().split('\n').find(l => /^❯ \S /.test(l) && !l.includes('Nouvelle tâche') && !l.includes('Répondre') && !l.includes('1/2/3')) ?? '').slice(4);
const key = async (k: string, ms = 120) => { stdin.write(k); await wait(ms); };
const type = async (t: string) => { for (const c of t) await key(c, 15); };
const { a, b, c } = demoSessions;
await wait(300);

ok(f().startsWith('1 attendent ta réponse · 1 en cours · 4 terminées'), 'démarrage sur la vue agents, compteurs en tête');
ok(['Épinglées', 'Attend ta réponse', 'En cours', 'Terminées'].every(g => f().includes(g)), 'groupes Épinglées / Attend ta réponse / En cours / Terminées');
ok(sel().includes('shop-cloud'), 'la session active est sélectionnée');
ok(f().includes('∙ migration-postgres-17'), 'sessions endormies avec ∙');

// Peek + permission answer from the agents view.
await key(' ');
ok(f().includes('APERÇU · shop-cloud') && f().includes('1. Oui'), 'Espace : aperçu avec les choix de la permission');
await key('2'); ok(f().includes('❯ 2. Oui, et ne plus demander'), '2 sélectionne le choix 2');
await key('\r', 300);
ok(a.pending.length === 0 && a.sessionAllow.has('Bash:npm'), 'Entrée : permission accordée pour la session (npm)');
await wait(1800);
ok(!f().includes('Attend ta réponse 1') || !sel().includes('shop-cloud'), 'la session quitte le groupe « Attend ta réponse »');
await key('\x1b');
ok(!f().includes('APERÇU'), 'Esc ferme l’aperçu');

// Navigation, attach and detach.
const before = sel();
await key('\x1b[B'); ok(sel() !== before, '↓ change de ligne');
await key('\x1b[A'); ok(sel() === before, '↑ revient');
await key('\r', 300);
ok(f().includes('── SESSIONS') && f().includes('OUTILS & FICHIERS'), 'Entrée : ouvre la conversation');
await key('\x1b[D', 300);
ok(f().includes('── AGENTS'), '← (saisie vide) : retour à la vue agents');
await key('\x1b[C', 300); ok(f().includes('OUTILS & FICHIERS'), '→ ouvre aussi'); await key('\x1b[D', 300);

// Dispatch a new task in the background.
const n0 = demoMgr.sessions.length;
await type('Ajoute un endpoint de santé'); await key('\r', 300);
const created = demoMgr.sessions[n0];
ok(demoMgr.sessions.length === n0 + 1 && created?.title === 'Ajoute un endpoint de santé', 'texte + Entrée : nouvelle session en arrière-plan, nommée d’après la tâche');
ok(f().includes('── AGENTS') && f().includes('Lancée en arrière-plan'), 'on reste sur la vue agents');
ok(agentState(created) === 'working' && /En cours \d/.test(f()), 'la nouvelle session est « En cours »');
await wait(2800);
ok(created.status === 'idle' && created.lines.some(l => l.kind === 'assistant'), 'elle termine (réponse simulée) → Terminées');

// @repo.
await type('@Shop.Api Vérifie les logs'); await key('\r', 300);
ok(demoMgr.sessions.at(-1)!.repoName === 'Shop.Api', '@repo : lancée dans le bon repo');

// Reply to an asleep session from the peek: it restarts.
const asleep = demoMgr.sessions.find(s => s.title === 'perf-dashboard')!;
for (let i = 0; i < 20 && !sel().includes('perf-dashboard'); i++) await key('\x1b[B', 150);
await key(' '); await type('Et le cache ?'); await key('\r', 300);
ok(asleep.status !== 'dormant' && asleep.lines.some(l => l.kind === 'user' && l.text === 'Et le cache ?'), 'réponse dans l’aperçu : la session endormie repart');
await key('\x1b'); await wait(2800);
ok(sel().includes('perf-dashboard'), 'la sélection suit la session quand elle change de groupe');

// Pin, stop, remove, rename, group by repo, filters.
for (let i = 0; i < 20 && !sel().includes('fix-ci-flaky'); i++) await key('\x1b[A', 150);
await key('\x14'); ok(b.pinned && f().includes('Épinglées 2'), 'Ctrl+T épingle');
await key('\x18'); ok(b.status === 'dormant' && f().includes('Ctrl+X à nouveau'), 'Ctrl+X arrête (session endormie, historique gardé)');
await key('\x18'); ok(!demoMgr.sessions.includes(b), 'Ctrl+X deux fois : retirée de la liste');
await key('\x12'); await key('\x15'); await type('doc-v2-final'); await key('\r');
const renamed = demoMgr.sessions.find(s => s.title === 'doc-v2-final');
ok(!!renamed, 'Ctrl+R renomme');
await key('\x13'); ok(['Shop.Auth', 'Shop.Web', 'Shop.Api'].every(r => f().split('\n').some(l => l.startsWith(r + ' '))), 'Ctrl+S : vue par projet');
await key('\x13'); ok(f().includes('Attend ta réponse') || f().includes('En cours'), 'Ctrl+S à nouveau : vue par état');

// Project view (Tab): projects without a session, and starting one there.
await key('\t');
ok(/ Par projet /.test(f()) && f().includes('Sans session 2'), 'Tab : vue par projet, avec « Sans session 2 »');
ok(f().includes('+ Shop.Infra') && f().includes('+ Shop.Mobile'), 'les projets sans session sont listés (+)');
for (let i = 0; i < 30 && !sel().includes('Shop.Mobile'); i++) await key('\x1b[B', 150);
ok(f().includes('Entrée : nouvelle session') && f().includes('Tâche pour Shop.Mobile'), 'projet sélectionné : invite « Tâche pour Shop.Mobile »');
const n1 = demoMgr.sessions.length;
await type('Initialise le projet React Native'); await key('\r', 300);
const mob = demoMgr.sessions[n1];
ok(mob?.repoName === 'Shop.Mobile' && f().includes('── AGENTS'), 'tâche sur un projet sans session : lancée dans ce projet, en arrière-plan');
ok(!f().includes('+ Shop.Mobile') && f().split('\n').some(l => l.startsWith('Shop.Mobile ')), 'le projet passe dans les projets avec sessions');
for (let i = 0; i < 30 && !sel().includes('Shop.Infra'); i++) await key('\x1b[B', 150);
const n2 = demoMgr.sessions.length;
await key('\r', 300);
ok(demoMgr.sessions.length === n2 + 1 && demoMgr.active?.repoName === 'Shop.Infra' && f().includes('OUTILS & FICHIERS'), 'Entrée seule sur un projet : nouvelle session vide, conversation ouverte');
await key('\x1b[D', 300);
ok(/ Par projet /.test(f()), 'retour : la vue par projet est conservée');
await key('\t'); ok(/ Par état /.test(f()) && f().includes('Terminées'), 'Tab : retour à la vue par état');
await type('s:cours'); ok(f().includes('En cours') && !f().includes('Terminées'), 'filtre s:cours');
await key('\x1b'); await type('r:web'); ok(f().split('\n').filter(l => l.includes(' · ') && /[✻∙*✢✶✽·]/.test(l.slice(0, 4))).every(l => l.includes('Shop.Web')), 'filtre r:web');
await key('\x1b');
await key('?'); ok(f().includes('VUE AGENTS · RACCOURCIS'), '? : aide'); await key('x');

console.log(fails ? `${fails} échec(s)` : 'tout est OK');
process.exit(fails ? 1 : 0);
