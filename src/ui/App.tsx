import React, { useEffect, useReducer, useState } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { AgentsView, agentState } from './agents.js';
import { PromptInput } from './PromptInput.js';
import type { SessionManager } from '../core/manager.js';
import type { Session } from '../core/session.js';
import type { Repo } from '../core/config.js';
import type { RunManager, Run } from '../core/runner.js';
import { RunsPanel, LaunchPicker, RunsOverlay } from './runs.js';
import { wheelBus } from '../core/mouse.js';
import { SessionList, TasksPanel, ActivityPanel, Chat, PermissionPrompt, StatusLine, PromptRule, Rule } from './panels.js';
import { RepoPicker, HistoryPicker } from './pickers.js';
import { theme, gb } from './theme.js';

type Overlay = 'none' | 'repos' | 'history' | 'help' | 'launch' | 'runs';
const MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const;

const HELP = [
  'Ctrl+N     nouvelle session (choix du repo)',
  'Ctrl+R     historique : chercher une session et l’ajouter à la liste',
  '○ endormie : l’historique s’affiche, ton premier message la reprend',
  '◎ ouverte dans un autre terminal : reprise en copie (fork)',
  'Alt+1-9    aller à la session N',
  'Ctrl+O/B   session suivante / précédente',
  'Ctrl+G     prochaine session qui attend (▲ / •)',
  'Ctrl+T     masquer / afficher les panneaux',
  'Ctrl+W     fermer la session active',
  'Ctrl+L     lancer un projet .NET (profil launchSettings)',
  'Ctrl+P     applis lancées : logs, stop, restart, envoyer à Claude',
  'Shift+Tab  changer de mode (default → accept edits → plan)',
  'Esc        interrompre Claude',
  'PgUp/PgDn  faire défiler la conversation (molette aussi)',
  'Shift+↑↓   défiler de 3 lignes · Début/Fin (saisie vide) : haut/bas',
  'Permission : ↑↓ + Entrée, ou 1 / 2 / 3, Esc = non',
  '/model <id> · /mode <…> · autres /commandes envoyées à Claude',
  '←          (saisie vide) revenir à la vue agents',
  'Ctrl+C     quitter',
];

const TASK_ROWS = 5;
const TOOL_ROWS = 4;

/** Rows each block will take, so the chat gets exactly what is left. */
function budget(s: Session | undefined, width: number, panels: boolean) {
  if (!s) return { tasks: 0, activity: 0, perm: 0 };
  const agents = [...s.agents.values()].filter(a => a.status === 'running').length;
  const tasks = s.todos.length || agents ? 1 + Math.min(TASK_ROWS, s.todos.length + Math.min(agents, 3)) : 0;
  const toolCount = s.lines.filter(l => l.kind === 'tool').length;
  const activity = panels ? 1 + Math.max(1, Math.min(TOOL_ROWS, toolCount)) + (s.files.size ? 1 : 0) : 0;
  let perm = 0;
  const p = s.pending[0];
  if (p) {
    const detail = p.toolName === 'Bash' ? String(p.input.command ?? '') : p.summary;
    let diff = 0;
    if (p.toolName === 'Write') diff = String(p.input.content ?? '').split('\n').length;
    if (p.toolName === 'Edit') diff = String(p.input.old_string ?? '').split('\n').length + String(p.input.new_string ?? '').split('\n').length;
    perm = 1 + Math.min(3, Math.ceil(detail.length / Math.max(1, width - 2))) + (p.input.description ? 1 : 0)
      + Math.min(diff, 8) + (diff > 8 ? 1 : 0) + 1 + 3 + 1;
  }
  return { tasks, activity, perm };
}

export function App({ mgr, runs, repos, fixedSize, startView = 'agents' }: { mgr: SessionManager; runs: RunManager; repos: Repo[]; fixedSize?: { columns: number; rows: number }; startView?: 'agents' | 'session' }) {
  const [, force] = useReducer(x => x + 1, 0);
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<'agents' | 'session'>(startView);
  const [overlay, setOverlay] = useState<Overlay>(mgr.sessions.length || startView === 'agents' ? 'none' : 'repos');
  const { exit } = useApp();
  const [text, setText] = useState('');
  const [panels, setPanels] = useState(true);
  const [permSel, setPermSel] = useState(0);
  const win = useWindowSize();
  const width = fixedSize?.columns ?? win.columns ?? 80;
  const height = fixedSize?.rows ?? win.rows ?? 50;

  useEffect(() => {
    let t: NodeJS.Timeout | undefined;
    const onChange = () => { if (!t) t = setTimeout(() => { t = undefined; force(); }, 50); };
    const onAttention = () => { if (!fixedSize) process.stdout.write('\x07'); };
    mgr.on('change', onChange);
    mgr.on('attention', onAttention);
    runs.on('change', onChange);
    return () => { mgr.off('change', onChange); mgr.off('attention', onAttention); runs.off('change', onChange); };
  }, [mgr]);

  const s = mgr.active;
  const busy = !!s?.turnStart;
  const overlayRef = React.useRef(overlay);
  overlayRef.current = overlay;

  // Scroll by `delta` rows (positive = up, towards older messages).
  const scrollBy = (delta: number) => {
    const cur = mgr.active;
    if (!cur) return;
    cur.scroll = Math.max(0, Math.min(cur.maxScroll, cur.scroll + delta));
    force();
  };
  useEffect(() => {
    const onWheel = (dir: 1 | -1) => { if (overlayRef.current === 'none') scrollBy(dir === -1 ? 3 : -3); };
    wheelBus.on('wheel', onWheel);
    return () => { wheelBus.off('wheel', onWheel); };
  }, [mgr]);
  const pending = s?.pending[0];

  // Spinner / blinking dot, only while something is running (any session in the agents view).
  const anyBusy = view === 'agents' ? mgr.sessions.some(x => x.turnStart) : busy;
  useEffect(() => {
    if (!anyBusy) return;
    const id = setInterval(() => setTick(x => x + 1), 120);
    return () => clearInterval(id);
  }, [anyBusy]);

  // Terminal tab title, like `claude agents`: "2 attendent ta réponse · cc-portrait".
  const awaiting = mgr.sessions.filter(x => agentState(x) === 'input').length;
  useEffect(() => {
    if (fixedSize) return;
    process.stdout.write(`\x1b]0;${awaiting ? `${awaiting} attendent ta réponse · ` : ''}cc-portrait\x07`);
  }, [awaiting]);
  useEffect(() => setPermSel(0), [pending]);

  const answer = (k: number) => s?.answer(k === 0 ? 'allow' : k === 1 ? 'always' : 'deny');

  useInput((input, key) => {
    if (view === 'agents' && overlay === 'none') return; // the agents view owns the keyboard
    if (overlay === 'help') return setOverlay('none');
    if (overlay !== 'none') return; // pickers own the keyboard
    if (key.ctrl && input === 'n') return setOverlay('repos');
    if (key.ctrl && input === 'r') return setOverlay('history');
    if (key.ctrl && input === 'o') return mgr.next();
    if (key.ctrl && input === 'b') return mgr.prev();
    if (key.ctrl && input === 'g') return mgr.nextAttention();
    if (key.ctrl && input === 't') return setPanels(p => !p);
    if (key.ctrl && input === 'w') return mgr.closeActive();
    if (key.ctrl && input === 'l' && s) return setOverlay('launch');
    if (key.ctrl && input === 'p') return setOverlay('runs');
    if (key.meta && /^[1-9]$/.test(input)) return mgr.focus(Number(input) - 1);
    if (!s) return;
    if (key.leftArrow && !text && !pending && !key.meta && !key.ctrl) return setView('agents');
    if (key.tab && key.shift) return void s.cycleMode();
    const page = Math.max(3, chatRows - 3);
    if (key.pageUp) return scrollBy(page);
    if (key.pageDown) return scrollBy(-page);
    if (key.shift && key.upArrow) return scrollBy(3);
    if (key.shift && key.downArrow) return scrollBy(-3);
    if (!text && !pending && key.home) return scrollBy(Infinity);
    if (!text && !pending && key.end) return scrollBy(-Infinity);
    if (pending) {
      if (key.upArrow) return setPermSel(i => (i + 2) % 3);
      if (key.downArrow) return setPermSel(i => (i + 1) % 3);
      if (/^[123]$/.test(input)) return answer(Number(input) - 1);
      if (key.return) return answer(permSel);
      if (key.escape) return answer(2);
      return;
    }
    if (key.escape && busy) return void s.interrupt();
  });

  const sendLogs = (r: Run) => {
    if (!s) return;
    const t = r.target;
    s.send(`Logs de ${t.project} (profil « ${t.profile} »${t.environment ? `, ${t.environment}` : ''}, statut : ${r.status}). `
      + `Fichier complet : ${r.logFile}\n\n\`\`\`\n${r.lines.slice(-60).join('\n')}\n\`\`\``);
    setOverlay('none');
  };

  const submit = (v: string) => {
    const value = v.trim();
    setText('');
    if (!value || !s) return;
    const [cmd, arg] = value.split(/\s+/, 2);
    if (cmd === '/model' && arg) return void s.setModel(arg);
    if (cmd === '/mode' && (MODES as readonly string[]).includes(arg)) return void s.setMode(arg as typeof MODES[number]);
    if (cmd === '/new') return setOverlay('repos');
    if (cmd === '/history' || cmd === '/resume') return setOverlay('history');
    if (cmd === '/clear') { mgr.closeActive(); mgr.create(s.cwd); return; }
    s.send(value); // other /commands (/compact, /review…) go to Claude as-is
  };

  // ---- layout (portrait, top → bottom) ----
  // sessions · tasks · chat · tools & files · prompt (or permission) · context
  const runsH = runs.runs.length && overlay !== 'runs' ? 1 + Math.min(runs.runs.length, 4) : 0;
  const sessionRows = Math.max(3, mgr.cfg.sessionRows ?? 8);
  const listH = 1 + Math.max(1, Math.min(mgr.sessions.length, sessionRows)) + runsH;
  const b = budget(s, width, panels && height >= 30);
  const promptH = pending ? b.perm : 3;
  const ctxH = 2;
  const sepH = 1; // rule between the top panels and the chat
  const chatRows = Math.max(3, height - listH - b.tasks - sepH - b.activity - promptH - ctxH);
  const overlayRows = height - listH;

  const attach = (target: Session) => {
    const i = mgr.sessions.indexOf(target);
    if (i >= 0) mgr.focus(i);
    setView('session');
  };

  if (view === 'agents' && (overlay === 'none' || overlay === 'help')) {
    return (
      <AgentsView mgr={mgr} repos={repos} width={width} height={height} tick={tick}
        onAttach={attach} onNewSession={cwd => attach(mgr.create(cwd))} onHistory={() => setOverlay('history')} onExit={() => exit()} />
    );
  }

  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <SessionList mgr={mgr} width={width} maxRows={sessionRows} />
      {overlay !== 'runs' && <RunsPanel runs={runs} width={width} />}
      {overlay === 'launch' && s && (
        <LaunchPicker cwd={s.cwd} runs={runs} width={width} rows={overlayRows}
          onPick={t => { runs.launch(t); setOverlay('none'); }}
          onCancel={() => setOverlay('none')} />
      )}
      {overlay === 'runs' && (
        <RunsOverlay runs={runs} width={width} rows={overlayRows}
          onClose={() => setOverlay('none')} onLaunch={() => setOverlay('launch')} onSendToClaude={sendLogs} />
      )}
      {overlay === 'repos' && (
        <RepoPicker repos={repos} width={width} rows={overlayRows}
          onPick={r => { mgr.create(r.path); setOverlay('none'); }}
          onCancel={() => setOverlay('none')} />
      )}
      {overlay === 'history' && (
        <HistoryPicker width={width} rows={overlayRows} load={() => mgr.history()}
          onPick={info => { mgr.resume(info); setOverlay('none'); }}
          onCancel={() => setOverlay('none')} />
      )}
      {overlay === 'help' && (
        <Box flexDirection="column">
          <Rule title="RACCOURCIS" right="une touche pour fermer" width={width} />
          {HELP.map(h => <Text key={h}>{h}</Text>)}
        </Box>
      )}
      {overlay === 'none' && s && (
        <>
          <TasksPanel s={s} width={width} maxRows={TASK_ROWS} />
          {/* separates the top panels (sessions / RUN / tasks) from the conversation */}
          <Rule width={width} />
          <Chat s={s} width={width} rows={chatRows} tick={tick} />
          {b.activity > 0 && <ActivityPanel s={s} width={width} maxRows={TOOL_ROWS + 1} />}
          {pending ? (
            <Box flexDirection="column">
              <PermissionPrompt s={s} width={width} selected={permSel} />
              <Rule width={width} />
            </Box>
          ) : (
            <Box flexDirection="column">
              <PromptRule width={width} title={s.title} />
              <Box>
                <Text color={gb.fg}>{'❯ '}</Text>
                <PromptInput value={text} onChange={setText} onSubmit={submit}
                  onEmptyKey={k => (k === '?' ? (setOverlay('help'), true) : false)}
                  placeholder={busy ? 'Claude travaille… (esc pour interrompre)'
                    : s.status === 'dormant' ? (s.openElsewhere ? 'Ouverte dans un autre terminal : ton message la reprendra en copie' : 'Écris pour reprendre cette session')
                    : s.status === 'starting' ? 'Démarrage de Claude…'
                    : 'Message pour Claude'} />
              </Box>
              <PromptRule width={width} />
            </Box>
          )}
          <StatusLine s={s} usage={mgr.planUsage} width={width} />
        </>
      )}
      {overlay === 'none' && !s && (
        <Text color={theme.dim}>Aucune session. Ctrl+N pour démarrer, Ctrl+R pour reprendre.</Text>
      )}
    </Box>
  );
}
