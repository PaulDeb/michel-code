import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { renameSession } from '@anthropic-ai/claude-agent-sdk';
import type { SessionManager } from '../core/manager.js';
import type { Session } from '../core/session.js';
import type { Repo } from '../core/config.js';
import { PromptInput } from './PromptInput.js';
import { Rule, PERM_TITLE, permissionOptions } from './panels.js';
import { Markdown } from './markdown.js';
import { theme, gb, SPINNER, ago, truncate, modelLabel } from './theme.js';

/** State of a session as the agents view shows it (same states as `claude agents`). */
export type AgentState = 'input' | 'working' | 'done' | 'idle' | 'failed' | 'stopped';
type Group = 'pinned' | 'input' | 'working' | 'done';

const GROUPS: { id: Group; label: string }[] = [
  { id: 'pinned', label: 'Épinglées' },
  { id: 'input', label: 'Attend ta réponse' },
  { id: 'working', label: 'En cours' },
  { id: 'done', label: 'Terminées' },
];
const STATE_WORD: Record<AgentState, string> = {
  input: 'Attend ta réponse', working: 'En cours', done: 'Terminée', idle: 'Prête', failed: 'Échec', stopped: 'Endormie',
};

const lastAssistant = (s: Session) => {
  for (let i = s.lines.length - 1; i >= 0; i--) { const l = s.lines[i]; if (l.kind === 'assistant' && !l.agent) return l.text; }
  return undefined;
};
const plain = (t: string) => t.replace(/```[\s\S]*?```/g, ' ').replace(/[*`#>_]/g, '').replace(/\s+/g, ' ').trim();
/** Last sentence of the last answer when it is a question to the user. */
const question = (s: Session) => {
  const t = lastAssistant(s);
  if (!t) return undefined;
  const lines = t.trim().split('\n').map(plain).filter(Boolean);
  const q = lines[lines.length - 1];
  return q?.endsWith('?') ? q : undefined;
};

export function agentState(s: Session): AgentState {
  if (s.pending.length) return 'input';
  if (s.status === 'running' || s.status === 'starting') return 'working';
  if (s.status === 'error') return 'failed';
  if (s.status === 'dormant' || s.status === 'closed') return 'stopped';
  if (s.lines[s.lines.length - 1]?.kind === 'error') return 'failed'; // turn ended on an API error
  if (question(s)) return 'input';
  return s.lines.length ? 'done' : 'idle';
}

/** One-line status, like the Haiku summary of `claude agents` (here: derived from the session). */
export function agentSummary(s: Session, st: AgentState = agentState(s)): string {
  const p = s.pending[0];
  if (p) return `Autoriser ${PERM_TITLE[p.toolName] ?? p.toolName} : ${p.toolName === 'Bash' ? String(p.input.command ?? '') : p.summary}`;
  if (st === 'working') {
    const streamed = s.streaming.trim().split('\n').map(plain).filter(Boolean).pop();
    if (streamed) return streamed;
    const tool = [...s.lines].reverse().find(l => l.kind === 'tool' && l.status === 'running');
    if (tool && tool.kind === 'tool') return `${tool.name} ${tool.summary}`;
    return s.status === 'starting' ? 'Démarrage…' : 'Réflexion…';
  }
  if (st === 'failed') { const e = [...s.lines].reverse().find(l => l.kind === 'error'); return e ? plain(e.text) : 'Erreur'; }
  if (st === 'input') return question(s) ?? '';
  const last = lastAssistant(s);
  if (last) return plain(last.split('\n').find(l => l.trim()) ?? last);
  return s.firstPrompt ? plain(s.firstPrompt) : '';
}

function stateIcon(st: AgentState, tick: number): { icon: string; color: string } {
  switch (st) {
    case 'input': return { icon: '✻', color: gb.yellow };
    case 'working': return { icon: SPINNER[tick % SPINNER.length], color: theme.accent };
    case 'done': return { icon: '✻', color: gb.green };
    case 'idle': return { icon: '✻', color: gb.grey };
    case 'failed': return { icon: '✻', color: gb.red };
    case 'stopped': return { icon: '∙', color: gb.grey };
  }
}
const groupOf = (s: Session, st: AgentState): Group =>
  s.pinned ? 'pinned' : st === 'input' ? 'input' : st === 'working' ? 'working' : 'done';

/** Filters typed in the input: s:<état> n:<nom> r:<repo>. */
function parseFilters(text: string) {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length || !tokens.every(t => /^[snr]:/.test(t))) return null;
  return tokens.map(t => ({ k: t[0], v: t.slice(2).toLowerCase() }));
}
function matches(s: Session, st: AgentState, f: { k: string; v: string }[]) {
  return f.every(({ k, v }) =>
    k === 'n' ? s.title.toLowerCase().includes(v)
    : k === 'r' ? s.repoName.toLowerCase().includes(v)
    : (STATE_WORD[st].toLowerCase().includes(v) || st.includes(v) || (v === 'blocked' && st === 'input')));
}

type Entry =
  | { kind: 'header'; label: string; count: number; note?: string }
  | { kind: 'row'; s: Session; st: AgentState }
  | { kind: 'project'; repo: Repo }
  | { kind: 'gap' };
type Selectable = Extract<Entry, { kind: 'row' | 'project' }>;
export type GroupBy = 'state' | 'project';

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const keyOf = (e: Selectable) => (e.kind === 'row' ? e.s.localId : `p:${norm(e.repo.path)}`);

/** The project a session belongs to: the deepest known repo containing its folder, else the folder itself. */
export function projectOf(cwd: string, repos: Repo[]): Repo {
  const c = norm(cwd);
  let best: Repo | undefined;
  for (const r of repos) {
    const p = norm(r.path);
    if ((c === p || c.startsWith(p + '/')) && (!best || p.length > norm(best.path).length)) best = r;
  }
  return best ?? { name: cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd, path: cwd };
}

export function AgentsView({ mgr, repos, width, height, tick, onAttach, onNewSession, onHistory, onExit }: {
  mgr: SessionManager; repos: Repo[]; width: number; height: number; tick: number;
  onAttach: (s: Session) => void; onNewSession: (cwd: string) => void; onHistory: () => void; onExit: () => void;
}) {
  const [text, setText] = useState('');
  const [selKey, setSelKey] = useState<string | undefined>(mgr.active?.localId);
  const [peek, setPeek] = useState(false);
  const [choice, setChoice] = useState(0);
  // Kept in the config object so the choice survives opening a conversation and coming back.
  const [groupBy, setGroupByState] = useState<GroupBy>(mgr.cfg.agentsGroupBy ?? 'state');
  const setGroupBy = (g: GroupBy) => { mgr.cfg.agentsGroupBy = g; setGroupByState(g); setNotice(''); };
  const toggleGroup = () => setGroupBy(groupBy === 'state' ? 'project' : 'state');
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [help, setHelp] = useState(false);
  const [notice, setNotice] = useState('');
  const lastX = useRef<{ id: string; at: number } | null>(null);

  // ---- entries (group headers + rows), in display order ----
  const filters = renaming ? null : parseFilters(text);
  const entries = useMemo(() => {
    const rows = mgr.sessions.map(s => ({ s, st: agentState(s) })).filter(r => !filters || matches(r.s, r.st, filters));
    const out: Entry[] = [];
    const push = (header: Extract<Entry, { kind: 'header' }>, items: Entry[]) => {
      if (out.length) out.push({ kind: 'gap' }); // blank line between groups, as in `claude agents`
      out.push(header, ...items);
    };
    if (groupBy === 'project') {
      // Every known project, with its sessions; projects without a session come last.
      const projects = new Map<string, { repo: Repo; rows: typeof rows }>();
      for (const r of repos) projects.set(norm(r.path), { repo: r, rows: [] });
      for (const row of rows) {
        const repo = projectOf(row.s.cwd, repos);
        const k = norm(repo.path);
        if (!projects.has(k)) projects.set(k, { repo, rows: [] });
        projects.get(k)!.rows.push(row);
      }
      const all = [...projects.values()];
      const withSessions = all.filter(p => p.rows.length)
        .map(p => ({ ...p, rows: p.rows.sort((a, b) => Number(b.s.pinned) - Number(a.s.pinned) || b.s.createdAt - a.s.createdAt) }))
        .sort((a, b) => Math.max(...b.rows.map(r => r.s.createdAt)) - Math.max(...a.rows.map(r => r.s.createdAt)));
      for (const p of withSessions) {
        const waiting = p.rows.filter(r => r.st === 'input').length;
        push({ kind: 'header', label: p.repo.name, count: p.rows.length, note: waiting ? `${waiting} attend${waiting > 1 ? 'ent' : ''} ta réponse` : undefined },
          p.rows.map(r => ({ kind: 'row' as const, ...r })));
      }
      const nameFilter = filters?.find(f => f.k === 'r')?.v;
      const empty = filters && filters.some(f => f.k !== 'r') ? [] // state / name filters: only sessions
        : all.filter(p => !p.rows.length && (!nameFilter || p.repo.name.toLowerCase().includes(nameFilter)))
          .sort((a, b) => a.repo.name.localeCompare(b.repo.name));
      if (empty.length) push({ kind: 'header', label: 'Sans session', count: empty.length }, empty.map(p => ({ kind: 'project' as const, repo: p.repo })));
    } else {
      for (const g of GROUPS) {
        const inGroup = rows.filter(r => groupOf(r.s, r.st) === g.id).sort((a, b) => b.s.createdAt - a.s.createdAt); // stable: rows don't jump while sessions work
        if (inGroup.length) push({ kind: 'header', label: g.label, count: inGroup.length }, inGroup.map(r => ({ kind: 'row' as const, ...r })));
      }
    }
    return out;
    // mgr mutates in place: recompute on every render tick
  }, [mgr.sessions.length, mgr.sessions.map(s => `${s.status}${s.pinned}${s.pending.length}${s.lines.length}`).join(), groupBy, text, renaming, tick, repos]);
  const selectable = entries.filter((e): e is Selectable => e.kind === 'row' || e.kind === 'project');
  const selIdx = Math.max(0, selectable.findIndex(e => keyOf(e) === selKey));
  const cur = selectable[selIdx];
  const selected = cur?.kind === 'row' ? cur.s : undefined;
  const selProject = cur?.kind === 'project' ? cur.repo : undefined;
  useEffect(() => { if (!selectable.find(e => keyOf(e) === selKey) && selectable[0]) setSelKey(keyOf(selectable[0])); });
  useEffect(() => setChoice(0), [selected?.pending[0]]);
  useEffect(() => { if (!selected) setPeek(false); }, [selected]);

  const counts = { input: 0, working: 0, done: 0 };
  for (const s of mgr.sessions) { const st = agentState(s); if (st === 'input') counts.input++; else if (st === 'working') counts.working++; else counts.done++; }

  const move = (d: number) => { const e = selectable[Math.max(0, Math.min(selectable.length - 1, selIdx + d))]; if (e) setSelKey(keyOf(e)); setNotice(''); };
  const jumpGroup = (d: 1 | -1) => {
    const at = entries.indexOf(cur as Entry);
    for (let i = at + d; i >= 0 && i < entries.length; i += d) {
      if (entries[i].kind === 'header') {
        const e = entries[i + 1];
        if ((e?.kind === 'row' || e?.kind === 'project') && (d > 0 || i < at - 1)) { setSelKey(keyOf(e)); return; }
      }
    }
  };
  /** @repo: a configured repo, else the folder of a session in the list. */
  const repoFor = (name: string): Repo | undefined => {
    const n = name.toLowerCase();
    const repo = repos.find(r => r.name.toLowerCase() === n) ?? repos.find(r => r.name.toLowerCase().startsWith(n));
    if (repo) return repo;
    const s = mgr.sessions.find(x => x.repoName.toLowerCase().startsWith(n));
    return s ? { name: s.repoName, path: s.cwd } : undefined;
  };
  const target = selProject?.path ?? selected?.cwd ?? repos[0]?.path ?? process.cwd();
  const targetName = selProject?.name ?? (selected ? projectOf(selected.cwd, repos).name : target.split(/[\\/]/).pop());

  const submit = (v: string) => {
    const value = v.trim();
    if (renaming) {
      if (value) {
        renaming.title = value;
        if (renaming.sessionId) renameSession(renaming.sessionId, value, { dir: renaming.cwd }).catch(() => {});
        renaming.emit('change');
      }
      setRenaming(null); setText(''); return;
    }
    // Peek open: the input replies to the selected session.
    if (peek && selected) {
      const p = selected.pending[0];
      if (p && !value) { selected.answer(choice === 0 ? 'allow' : choice === 1 ? 'always' : 'deny'); return; }
      if (!value) return;
      setText('');
      if (value === '/stop') { selected.stop(); setNotice(`${selected.title} : arrêtée`); return; }
      if (p) selected.answer('deny'); // a typed reply to a permission = "No, and tell Claude what to do"
      selected.send(value);
      return;
    }
    if (!value) {
      if (selected) onAttach(selected);
      else if (selProject) onNewSession(selProject.path); // project without a session: open a new, empty one
      return;
    }
    if (filters) return;
    setText('');
    const [cmd, ...rest] = value.split(/\s+/);
    if (cmd === '/exit' || cmd === '/quit') return onExit();
    if (cmd === '/resume') return onHistory();
    if (cmd === '/model' && rest[0]) { mgr.cfg.model = rest[0]; setNotice(`Nouvelles sessions : ${modelLabel(rest[0])}`); return; }
    let cwd = target, prompt = value;
    const at = /^@(\S+)\s+([\s\S]+)$/.exec(value);
    if (at) {
      const r = repoFor(at[1]);
      if (!r) { setNotice(`Repo « ${at[1]} » introuvable`); setText(value); return; }
      cwd = r.path; prompt = at[2];
    }
    const s = mgr.dispatch(cwd, prompt);
    setSelKey(s.localId);
    setNotice(`Lancée en arrière-plan : ${s.title}`);
  };

  useInput((input, key) => {
    if (help) { setHelp(false); return; }
    if (renaming) { if (key.escape) { setRenaming(null); setText(''); } return; }
    if (key.tab && !key.shift) return toggleGroup();
    if (key.upArrow && key.meta) return jumpGroup(-1);
    if (key.downArrow && key.meta) return jumpGroup(1);
    if (key.upArrow) return move(-1);
    if (key.downArrow) return move(1);
    if (key.pageUp) return move(-10);
    if (key.pageDown) return move(10);
    if (!text && key.home) return move(-Infinity);
    if (!text && key.end) return move(Infinity);
    if (!text && key.rightArrow) { if (selected) onAttach(selected); else if (selProject) onNewSession(selProject.path); return; }
    if (key.escape) { if (peek) setPeek(false); else if (text) setText(''); return; }
    if (key.meta && /^[1-9]$/.test(input)) { const r = selectable.filter(e => e.kind === 'row')[Number(input) - 1]; if (r?.kind === 'row') onAttach(r.s); return; }
    if (!key.ctrl) return;
    if (input === 's') return toggleGroup();
    if (input === 'f') return setText('n:');
    if (!selected) return;
    if (input === 't') { selected.pinned = !selected.pinned; selected.emit('change'); return; }
    if (input === 'r') { setRenaming(selected); setText(selected.title); return; }
    if (input === 'x') {
      const again = lastX.current && lastX.current.id === selected.localId && Date.now() - lastX.current.at < 2000;
      if (again || selected.status === 'dormant' || selected.status === 'closed') {
        mgr.remove(selected); lastX.current = null; setNotice('Retirée de la liste (le transcript reste sur le disque)');
      } else {
        selected.stop(); lastX.current = { id: selected.localId, at: Date.now() };
        setNotice('Arrêtée · Ctrl+X à nouveau pour la retirer de la liste');
      }
    }
  });

  // Swallow keys typed into an empty input: Space = peek, ? = help, 1-3 = permission choice.
  const onEmptyKey = (k: string) => {
    if (renaming) return false;
    if (k === ' ') {
      if (selected) setPeek(p => !p);
      else if (selProject) setNotice(`${selProject.name} : pas encore de session · Entrée pour en démarrer une, ou écris une tâche`);
      return true;
    }
    if (k === '?') { setHelp(true); return true; }
    if (peek && selected?.pending.length && /^[1-3]$/.test(k)) { setChoice(Number(k) - 1); return true; }
    return false;
  };

  // ---- layout ----
  const peekH = peek && selected ? Math.min(14, Math.floor(height * 0.4)) : 0;
  const bottomH = 3 + 1; // input between two rules + hints
  const listRows = Math.max(3, height - 3 - peekH - bottomH);
  // Window over the entries, keeping the selected row visible.
  const selEntry = entries.indexOf(cur as Entry);
  const from = Math.max(0, Math.min(selEntry - Math.floor(listRows / 2), entries.length - listRows));
  const visible = entries.slice(from, from + listRows);
  const nameW = Math.min(26, Math.max(10, ...selectable.map(e => (e.kind === 'row' ? e.s.title : e.repo.name).length))) + 2;
  const ageW = 5;

  if (help) return <AgentsHelp width={width} height={height} />;

  const tab = (g: GroupBy, label: string) => (
    <Text bold={groupBy === g} inverse={groupBy === g} color={groupBy === g ? theme.accent : theme.dim}>{` ${label} `}</Text>
  );

  return (
    <Box flexDirection="column" width={width} height={height}>
      <Text wrap="truncate">
        <Text color={gb.yellow}>{counts.input} attendent ta réponse</Text>
        <Text color={theme.dim}> · </Text><Text color={theme.accent}>{counts.working} en cours</Text>
        <Text color={theme.dim}> · </Text><Text color={gb.green}>{counts.done} terminées</Text>
      </Text>
      <Rule title="AGENTS" right={`nouvelles sessions : ${mgr.cfg.model ? modelLabel(mgr.cfg.model) : 'modèle par défaut'}`} width={width} />
      <Box>
        {tab('state', 'Par état')}<Text> </Text>{tab('project', 'Par projet')}
        <Text color={theme.dim}>  Tab pour changer</Text>
      </Box>
      <Box flexDirection="column" height={listRows} overflow="hidden">
        {!selectable.length && <Text color={theme.dim}>{filters ? 'Aucune session ne correspond au filtre.' : 'Aucune session. Écris une tâche ci-dessous pour en lancer une.'}</Text>}
        {visible.map((e, k) => e.kind === 'gap' ? <Text key={`g${from + k}`}> </Text> : e.kind === 'header' ? (
          <Box key={`h${from + k}`}>
            <Text bold color={gb.fg}>{e.label}</Text><Text color={theme.dim}> {e.count}</Text>
            {e.note ? <Text color={gb.yellow}>  {e.note}</Text> : null}
          </Box>
        ) : e.kind === 'project' ? (
          <ProjectRow key={keyOf(e)} repo={e.repo} width={width} nameW={nameW} selected={e === cur} />
        ) : (
          <AgentRow key={e.s.localId} s={e.s} st={e.st} tick={tick} width={width} nameW={nameW} ageW={ageW}
            selected={e === cur} showState={groupBy === 'project'} showRepo={groupBy === 'state'} />
        ))}
      </Box>
      {peek && selected ? <Peek s={selected} st={agentState(selected)} width={width} rows={peekH} choice={choice} /> : null}
      <Rule width={width} />
      <Box>
        <Text color={gb.fg}>{'❯ '}</Text>
        <PromptInput value={text} onChange={setText} onSubmit={submit} onEmptyKey={onEmptyKey}
          placeholder={renaming ? 'Nouveau nom…'
            : peek && selected ? (selected.pending.length ? '1/2/3 puis Entrée, ou écris pour refuser et répondre' : `Répondre à ${selected.title}…`)
            : selProject ? `Tâche pour ${selProject.name} · Entrée seule : session vide`
            : `Nouvelle tâche dans ${targetName} (@repo pour changer) · filtres s: n: r:`} />
      </Box>
      <Rule width={width} />
      <Text wrap="truncate" color={notice ? theme.accent : theme.dim}>
        {notice || (selProject
          ? '↑↓ choisir · ⏎ nouvelle session · Tab par état/projet · ? aide'
          : '↑↓ choisir · espace aperçu · ⏎/→ ouvrir · Tab état/projet · ^T épingler · ^X arrêter · ? aide')}
      </Text>
    </Box>
  );
}

/** A project without any session yet (project view): Enter starts one. */
function ProjectRow({ repo, width, nameW, selected }: { repo: Repo; width: number; nameW: number; selected: boolean }) {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  const path = home && repo.path.startsWith(home) ? '~' + repo.path.slice(home.length) : repo.path;
  return (
    <Box width={width}>
      <Box width={2} flexShrink={0}><Text color={selected ? theme.accent : undefined}>{selected ? '❯' : ' '}</Text></Box>
      <Box width={2} flexShrink={0}><Text color={gb.green}>+</Text></Box>
      <Box width={nameW} flexShrink={0} paddingRight={2}><Text bold={selected} color={selected ? undefined : theme.dim} wrap="truncate">{repo.name}</Text></Box>
      <Box flexGrow={1} flexShrink={1}>
        <Text wrap="truncate" color={theme.dim}>{selected ? <Text color={gb.green}>Entrée : nouvelle session · </Text> : null}{path}</Text>
      </Box>
    </Box>
  );
}

function AgentRow({ s, st, tick, width, nameW, ageW, selected, showState, showRepo }: {
  s: Session; st: AgentState; tick: number; width: number; nameW: number; ageW: number; selected: boolean; showState: boolean; showRepo: boolean;
}) {
  const ic = stateIcon(st, tick);
  const summary = agentSummary(s, st);
  const dim = st === 'stopped' || st === 'idle';
  return (
    <Box width={width}>
      <Box width={2} flexShrink={0}><Text color={selected ? theme.accent : undefined}>{selected ? '❯' : ' '}</Text></Box>
      <Box width={2} flexShrink={0}><Text color={ic.color}>{ic.icon}</Text></Box>
      <Box width={nameW} flexShrink={0} paddingRight={2}><Text bold={selected} color={dim && !selected ? theme.dim : undefined} wrap="truncate">{s.title}</Text></Box>
      <Box flexGrow={1} flexShrink={1}>
        <Text wrap="truncate">
          {showState ? <Text color={ic.color}>{STATE_WORD[st]} · </Text> : null}
          {showRepo ? <Text color={gb.aqua}>{s.repoName} · </Text> : null}
          <Text color={st === 'input' ? gb.yellow : st === 'failed' ? gb.red : theme.dim}>{summary}</Text>
        </Text>
      </Box>
      <Box width={ageW} flexShrink={0} justifyContent="flex-end"><Text color={theme.dim}>{ago(s.createdAt)}</Text></Box>
    </Box>
  );
}

/** Space: what the session is asking, its result or its status, without opening it. */
function Peek({ s, st, width, rows, choice }: { s: Session; st: AgentState; width: number; rows: number; choice: number }) {
  const p = s.pending[0];
  const waiting = ago(s.lastActivity);
  const body = (() => {
    if (p) return (
      <Box flexDirection="column">
        <Text color={gb.yellow}>{PERM_TITLE[p.toolName] ?? p.toolName}</Text>
        <Text wrap="truncate">  {p.toolName === 'Bash' ? String(p.input.command ?? '') : p.summary}</Text>
        {permissionOptions(p).map((o, k) => (
          <Text key={k} color={k === choice ? theme.perm : undefined} wrap="truncate">{k === choice ? '❯ ' : '  '}{k + 1}. {o}</Text>
        ))}
      </Box>
    );
    if (st === 'working') {
      const tools = s.lines.filter(l => l.kind === 'tool' && !l.agent).slice(-Math.max(1, rows - 4));
      return (
        <Box flexDirection="column">
          {tools.map((l, k) => l.kind === 'tool' ? (
            <Text key={k} wrap="truncate"><Text color={l.status === 'running' ? theme.accent : l.status === 'ok' ? theme.ok : theme.err}>● </Text><Text bold>{l.name}</Text> <Text color={theme.dim}>{l.summary}</Text></Text>
          ) : null)}
          <Text color={theme.accent}>{agentSummary(s, st)}</Text>
        </Box>
      );
    }
    const last = [...s.lines].reverse().find(l => l.kind === 'assistant' || l.kind === 'error');
    if (last && (last.kind === 'assistant' || last.kind === 'error')) {
      const lines = last.text.trim().split('\n');
      const shown = lines.slice(-Math.max(1, rows - 3)).join('\n');
      return last.kind === 'error' ? <Text color={theme.err}>{shown}</Text> : <Markdown text={shown} />;
    }
    return <Text color={theme.dim}>{s.firstPrompt ?? 'Pas encore de message.'}</Text>;
  })();
  return (
    <Box flexDirection="column" height={rows} overflow="hidden">
      <Rule title={`APERÇU · ${truncate(s.title, Math.max(10, width - 40))}`} right={`${STATE_WORD[st].toLowerCase()} · ${s.status === 'dormant' ? `il y a ${ago(s.lastModified ?? s.lastActivity)}` : `depuis ${waiting}`}`} width={width} color={gb.yellow} />
      <Box flexDirection="column" paddingLeft={2} flexGrow={1} overflow="hidden">{body}</Box>
    </Box>
  );
}

const HELP_ROWS: [string, string][] = [
  ['↑ / ↓', 'choisir une session'], ['PgUp / PgDn, Début / Fin', 'page, début, fin'], ['Alt+↑ / Alt+↓', 'groupe précédent / suivant'],
  ['Entrée / →', 'ouvrir la conversation (← pour revenir ici)'], ['Espace', 'aperçu : question, résultat ou statut'],
  ['(aperçu) texte + Entrée', 'répondre à la session · /stop l’arrête'], ['(aperçu) 1 / 2 / 3 + Entrée', 'répondre à une permission'],
  ['Ctrl+T', 'épingler / désépingler'], ['Ctrl+X', 'arrêter · deux fois : retirer de la liste'], ['Ctrl+R', 'renommer'],
  ['Tab ou Ctrl+S', 'vue par état / par projet'], ['(par projet) Entrée sur +', 'nouvelle session dans un projet sans session'], ['Ctrl+F', 'chercher par nom (n:)'], ['Alt+1…9', 'ouvrir la session N'],
  ['texte + Entrée', 'nouvelle session en arrière-plan'], ['@repo texte', '… dans un autre repo'],
  ['s:état n:nom r:repo', 'filtres (combinables)'], ['/model <id>', 'modèle des prochaines sessions'], ['/resume', 'historique'], ['/exit', 'quitter'],
];

function AgentsHelp({ width, height }: { width: number; height: number }) {
  return (
    <Box flexDirection="column" width={width} height={height}>
      <Rule title="VUE AGENTS · RACCOURCIS" right="une touche pour fermer" width={width} />
      {HELP_ROWS.map(([k, v]) => (
        <Box key={k}><Box width={28} flexShrink={0}><Text color={gb.yellow}>{k}</Text></Box><Text wrap="truncate">{v}</Text></Box>
      ))}
    </Box>
  );
}
