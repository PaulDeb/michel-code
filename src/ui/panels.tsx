import React, { useEffect, useRef } from 'react';
import { Box, Text, useBoxMetrics, type DOMElement } from 'ink';
import { wheelBus } from '../core/mouse.js';
import type { Session, ChatLine, PendingPermission, PlanUsage } from '../core/session.js';
import type { SessionManager } from '../core/manager.js';
import { theme, statusIcon, fmtCost, fmtK, truncate, SPINNER, MODE_LABEL, gb, modelLabel, fmtDuration, ago } from './theme.js';
import { Markdown, markdownHeight, textRows } from './markdown.js';

/** One-line section header that replaces the boxes: "── TITLE ────── right". */
export function Rule({ title, right, width, color }: { title?: string; right?: string; width: number; color?: string }) {
  const head = title ? `── ${title} ` : '';
  const tail = right ? ` ${right}` : '';
  const fill = Math.max(0, width - head.length - tail.length);
  return (
    <Text wrap="truncate">
      <Text color={theme.rule}>{title ? '── ' : ''}</Text>
      {title ? <Text color={color ?? theme.accent} bold>{title} </Text> : null}
      <Text color={theme.rule}>{'─'.repeat(fill)}</Text>
      {right ? <Text color={theme.dim}>{tail}</Text> : null}
    </Text>
  );
}

// ───────────────────────────── top ─────────────────────────────

/** Sessions as a table: every column starts at the same position on each line. */
export function SessionList({ mgr, width, maxRows }: { mgr: SessionManager; width: number; maxRows: number }) {
  const total = mgr.sessions.reduce((a, s) => a + s.costUsd, 0);
  const dormant = mgr.sessions.length - mgr.liveCount;
  // Long lists scroll so the active session stays visible.
  const n = mgr.sessions.length;
  const from = Math.max(0, Math.min(mgr.activeIndex - Math.floor(maxRows / 2), n - maxRows));
  const rows = mgr.sessions.slice(from, from + maxRows);
  const idxW = String(n).length + 2;                       // "❯12"
  const repoW = Math.min(18, Math.max(4, ...rows.map(s => s.repoName.length))) + 2;
  const costW = Math.max(6, ...rows.map(s => fmtCost(s.costUsd).length)) + 1;
  const badgeW = 4, ctxW = 5;
  const asleepLabel = (s: Session) => (s.openElsewhere ? 'ouverte ailleurs' : `il y a ${ago(s.lastModified ?? Date.now())}`);
  // Right part: "ctx%  cost" for live sessions, age for dormant ones; same width on every row.
  const rightW = Math.max(ctxW + costW, ...rows.filter(s => s.status === 'dormant').map(s => asleepLabel(s).length + 1));
  const right = `${mgr.liveCount} actives${dormant ? ` · ${dormant} récentes` : ''} · ${fmtCost(total)}`;
  return (
    <Box flexDirection="column">
      <Rule title="SESSIONS" right={n > maxRows ? `${from + 1}-${from + rows.length}/${n} · ${right}` : right} width={width} />
      {n === 0 && <Text color={theme.dim}>Ctrl+N nouvelle session · Ctrl+R reprendre</Text>}
      {rows.map((s, k) => {
        const i = from + k;
        const active = i === mgr.activeIndex;
        const asleep = s.status === 'dormant';
        const st = asleep && s.openElsewhere ? { icon: '◎', color: gb.aqua } : statusIcon[s.status];
        const fg = active ? undefined : theme.dim;
        const badge = s.pending.length ? `▲${s.pending.length}` : s.unread ? '•' : '';
        return (
          <Box key={s.localId} width={width}>
            <Box width={idxW} flexShrink={0}>
              <Text color={active ? theme.accent : theme.dim} bold={active}>{(active ? '❯' : ' ') + String(i + 1).padStart(idxW - 2)}</Text>
            </Box>
            <Box width={2} flexShrink={0}><Text color={st.color}>{st.icon}</Text></Box>
            <Box width={repoW} flexShrink={0}><Text color={fg} bold={active} wrap="truncate">{s.repoName}</Text></Box>
            <Box flexGrow={1} flexShrink={1}><Text color={fg} bold={active} wrap="truncate">{s.title}</Text></Box>
            <Box width={badgeW} flexShrink={0} justifyContent="flex-end">
              <Text color={s.pending.length ? 'magenta' : theme.accent}>{badge}</Text>
            </Box>
            <Box width={rightW} flexShrink={0} justifyContent="flex-end">
              {asleep
                ? <Text color={s.openElsewhere ? gb.aqua : theme.dim} wrap="truncate">{asleepLabel(s)}</Text>
                : <Text color={theme.dim} wrap="truncate">{`${Math.round(s.contextPct)}%`.padStart(ctxW)}{fmtCost(s.costUsd).padStart(costW)}</Text>}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

export function TasksPanel({ s, width, maxRows }: { s: Session; width: number; maxRows: number }) {
  const agents = [...s.agents.values()].filter(a => a.status === 'running').slice(-3);
  if (!s.todos.length && !agents.length) return null;
  const done = s.todos.filter(t => t.status === 'completed').length;
  // Keep the in-progress item visible when the list is longer than the budget.
  const cur = Math.max(0, s.todos.findIndex(t => t.status !== 'completed'));
  const room = Math.max(1, maxRows - agents.length);
  const from = Math.max(0, Math.min(cur - 1, s.todos.length - room));
  const icon = { completed: '☒', in_progress: '☐', pending: '☐' } as const;
  return (
    <Box flexDirection="column">
      <Rule title="TÂCHES" right={s.todos.length ? `${done}/${s.todos.length}` : `${agents.length} agents`} width={width} />
      {s.todos.slice(from, from + room).map((t, i) => (
        <Text key={i} wrap="truncate" color={t.status === 'completed' ? theme.dim : undefined} bold={t.status === 'in_progress'} strikethrough={t.status === 'completed'}>
          {icon[t.status]} {t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content}
        </Text>
      ))}
      {agents.map(a => (
        <Text key={a.id} wrap="truncate">
          <Text color={theme.warn}>↳ </Text><Text color={theme.agent}>{a.type ?? 'agent'}</Text> {truncate(a.description, width - 20)}
        </Text>
      ))}
    </Box>
  );
}

// ───────────────────────────── chat ─────────────────────────────

const dotColor = { running: theme.dim, ok: theme.ok, error: theme.err } as const;

type Item = { key: string; h: number; el: React.ReactNode };

function chatItem(l: ChatLine, i: number, width: number, blink: boolean): Item | null {
  const k = `${i}`;
  const inner = width - 2; // after the "● " / "> " gutter
  switch (l.kind) {
    case 'user':
      return { key: k, h: textRows(l.text, inner) + 1, el: (
        <Box marginTop={1}><Text color={theme.dim}>{'> '}</Text><Box width={inner}><Text color={theme.dim}>{l.text}</Text></Box></Box>
      ) };
    case 'assistant':
      return { key: k, h: markdownHeight(l.text, inner) + (l.agent ? 1 : 0) + 1, el: (
        <Box marginTop={1}>
          <Text>● </Text>
          <Box width={inner} flexDirection="column">
            {l.agent ? <Text color={theme.agent}>[{l.agent}]</Text> : null}
            <Markdown text={l.text} />
          </Box>
        </Box>
      ) };
    case 'tool': {
      if (l.agent) return null; // sub-agent tools stay in the activity panel
      const dot = l.status === 'running' ? (blink ? '●' : ' ') : '●';
      return { key: k, h: l.result ? 3 : 2, el: (
        <Box marginTop={1} flexDirection="column">
          <Text wrap="truncate"><Text color={dotColor[l.status]}>{dot} </Text><Text bold>{l.name}</Text>({truncate(l.summary, width - l.name.length - 5)})</Text>
          {l.result ? <Text wrap="truncate" color={l.status === 'error' ? theme.err : theme.dim}>{'  ⎿  '}{l.result}</Text> : null}
        </Box>
      ) };
    }
    case 'info': return { key: k, h: textRows(l.text, width) + 1, el: <Box marginTop={1}><Text color={theme.dim}>{l.text}</Text></Box> };
    case 'error': return { key: k, h: textRows(`● ${l.text}`, width) + 1, el: <Box marginTop={1}><Text color={theme.err}>● {l.text}</Text></Box> };
  }
}

const BUTTON_BG = '#45403d';

/** Text of the centered "back to bottom" button shown while scrolled up. */
export function scrollButtonLabel(s: Session) {
  const n = `${s.scroll} ligne${s.scroll > 1 ? 's' : ''}`;
  return s.newBelow ? `  ● Nouveaux messages · ↓ ${n} · revenir en bas  ` : `  ↓ ${n} plus bas · revenir en bas  `;
}

/**
 * Conversation in the CLI's style. Rows are counted exactly, so the view can
 * scroll line by line: `s.scroll` rows up from the bottom.
 */
export function Chat({ s, width, rows, tick }: { s: Session; width: number; rows: number; tick: number }) {
  const blink = tick % 2 === 0;
  const all = s.lines.map((l, i) => chatItem(l, i, width, blink)).filter((x): x is Item => !!x);
  if (s.streaming) all.push({ key: 'stream', h: markdownHeight(s.streaming, width - 2) + 1, el: (
    <Box marginTop={1}><Text>● </Text><Box width={width - 2}><Markdown text={s.streaming} /></Box></Box>
  ) });
  if (s.turnStart && !s.pending.length) {
    const secs = Math.round((Date.now() - s.turnStart) / 1000);
    const frame = SPINNER[tick % SPINNER.length];
    all.push({ key: 'spin', h: 2, el: (
      <Box marginTop={1}>
        <Text color={theme.accent} wrap="truncate">{frame} Réflexion… <Text color={theme.dim}>({secs}s · ↓ {fmtK(s.turnOutTokens)} tokens · esc pour interrompre)</Text></Text>
      </Box>
    ) });
  }

  const rootRef = useRef<DOMElement>(null);
  const metrics = useBoxMetrics(rootRef);

  const total = all.reduce((a, x) => a + x.h, 0);
  // Reading above: keep the same lines on screen when content arrives below.
  if (s.scroll > 0 && total > s.chatRows && s.chatRows > 0) { s.scroll += total - s.chatRows; s.newBelow = true; }
  s.chatRows = total;
  const indicator = s.scroll > 0 ? 1 : 0;
  const view = Math.max(1, rows - indicator);
  s.maxScroll = Math.max(0, total - view);
  s.scroll = Math.max(0, Math.min(s.scroll, s.maxScroll));
  if (s.scroll === 0) s.newBelow = false;
  const label = scrollButtonLabel(s); // after the scroll/newBelow update above

  // Click on the "back to bottom" button. The app is full screen, so the chat's
  // top inside the root box is its screen row.
  useEffect(() => {
    const onClick = (x: number, y: number) => {
      if (s.scroll <= 0 || !metrics.hasMeasured) return;
      const row = metrics.top + metrics.height - 1;
      const start = Math.floor((width - label.length) / 2);
      if (y === row && x >= start - 1 && x <= start + label.length) { s.scroll = 0; s.newBelow = false; s.emit('change'); }
    };
    wheelBus.on('click', onClick);
    return () => { wheelBus.off('click', onClick); };
  });


  // Window of rows [start, end) and the items that intersect it.
  const end = total - s.scroll;
  const start = Math.max(0, end - view);
  const shown: Item[] = [];
  let y = 0, cutBottom = 0;
  for (const it of all) {
    if (y + it.h > start && y < end) { shown.push(it); cutBottom = Math.max(0, y + it.h - end); }
    y += it.h;
  }
  return (
    <Box ref={rootRef} flexDirection="column" height={rows} flexShrink={0}>
      {/* outer box clips the bottom (scrolled), inner box clips the top */}
      <Box height={view} overflow="hidden" flexDirection="column" flexShrink={0}>
        <Box height={view + cutBottom} flexShrink={0} overflow="hidden" flexDirection="column" justifyContent="flex-end">
          {shown.map(x => <Box key={x.key} flexShrink={0}>{x.el}</Box>)}
        </Box>
      </Box>
      {indicator ? (
        <Box justifyContent="center" width={width}>
          <Text backgroundColor={s.newBelow ? theme.accent : BUTTON_BG} color={s.newBelow ? '#1e1e1e' : gb.fg} bold={s.newBelow}>{label}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

// ───────────────────────── above the prompt ─────────────────────────

export function ActivityPanel({ s, width, maxRows }: { s: Session; width: number; maxRows: number }) {
  const tools = s.lines.filter((l): l is Extract<ChatLine, { kind: 'tool' }> => l.kind === 'tool').slice(-Math.max(1, maxRows - 1));
  const files = [...s.files.entries()];
  const sym = { running: '◌', ok: '✓', error: '✗' } as const;
  return (
    <Box flexDirection="column">
      <Rule title="OUTILS & FICHIERS" right={`${files.length} modifiés`} width={width} />
      {tools.length === 0 && <Text color={theme.dim}>Aucun appel d’outil</Text>}
      {tools.map(t => (
        <Text key={t.id} wrap="truncate">
          <Text color={dotColor[t.status] === theme.dim ? theme.warn : dotColor[t.status]}>{sym[t.status]} </Text>
          <Text bold>{t.name}</Text>
          {t.agent ? <Text color={theme.agent}> [{t.agent}]</Text> : null}
          <Text color={theme.dim}> {t.summary}</Text>
        </Text>
      ))}
      {files.length > 0 && (
        <Text wrap="truncate" color={theme.dim}>✎ {files.slice(-6).map(([f, n]) => `${f.split(/[\\/]/).pop()}${n > 1 ? `×${n}` : ''}`).join('  ')}</Text>
      )}
    </Box>
  );
}

/** Permission prompt modelled on the CLI's: header, detail, numbered choices. */
export const PERM_TITLE: Record<string, string> = {
  Bash: 'Commande Bash', Edit: 'Modifier le fichier', MultiEdit: 'Modifier le fichier', Write: 'Créer le fichier',
  WebFetch: 'Récupérer une page', NotebookEdit: 'Modifier le notebook',
};

export function permissionOptions(p: PendingPermission) {
  const scope = p.toolName === 'Bash' ? `les commandes \`${String(p.input.command ?? '').split(' ')[0]}\`` : p.toolName;
  return [
    'Oui',
    `Oui, et ne plus demander pour ${scope} dans cette session`,
    'Non, et dire à Claude quoi faire autrement (esc)',
  ];
}

function Diff({ p, width, maxLines }: { p: PendingPermission; width: number; maxLines: number }) {
  const i = p.input;
  const lines: { t: string; c: string }[] = [];
  if (p.toolName === 'Write') String(i.content ?? '').split('\n').forEach(t => lines.push({ t: `+ ${t}`, c: theme.ok }));
  else if (p.toolName === 'Edit') {
    String(i.old_string ?? '').split('\n').forEach(t => lines.push({ t: `- ${t}`, c: theme.err }));
    String(i.new_string ?? '').split('\n').forEach(t => lines.push({ t: `+ ${t}`, c: theme.ok }));
  }
  if (!lines.length) return null;
  const extra = lines.length - maxLines;
  return (
    <Box flexDirection="column" marginLeft={2}>
      {lines.slice(0, maxLines).map((l, k) => <Text key={k} color={l.c} wrap="truncate">{truncate(l.t, width - 4)}</Text>)}
      {extra > 0 ? <Text color={theme.dim}>… +{extra} lignes</Text> : null}
    </Box>
  );
}

export function PermissionPrompt({ s, width, selected }: { s: Session; width: number; selected: number }) {
  const p = s.pending[0];
  if (!p) return null;
  const isFile = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(p.toolName);
  const detail = p.toolName === 'Bash' ? String(p.input.command ?? '') : p.summary;
  const desc = typeof p.input.description === 'string' ? p.input.description : '';
  return (
    <Box flexDirection="column">
      <Rule title={PERM_TITLE[p.toolName] ?? p.toolName} right={s.pending.length > 1 ? `+${s.pending.length - 1} en attente` : undefined} width={width} color={theme.perm} />
      <Box flexDirection="column" marginLeft={2}>
        <Text>{truncate(detail, (width - 2) * 3)}</Text>
        {desc ? <Text color={theme.dim}>{desc}</Text> : null}
      </Box>
      {isFile ? <Diff p={p} width={width} maxLines={8} /> : null}
      <Text>Voulez-vous continuer ?</Text>
      {permissionOptions(p).map((o, k) => (
        <Text key={k} color={k === selected ? theme.perm : undefined} wrap="truncate">
          {k === selected ? '❯ ' : '  '}{k + 1}. {o}
        </Text>
      ))}
    </Box>
  );
}

// ───────────────────────── prompt & status line ─────────────────────────

/** Rule above the prompt: "──────── session-title ─". */
export function PromptRule({ width, title }: { width: number; title?: string }) {
  const t = title ? ` ${truncate(title, Math.max(10, width - 8))} ` : '';
  return (
    <Text wrap="truncate" color={gb.fg}>
      {'─'.repeat(Math.max(0, width - t.length - (title ? 1 : 0)))}{t}{title ? '─' : ''}
    </Text>
  );
}

const meter = (pct: number, cells = 10) => {
  const n = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
  return '█'.repeat(n) + '░'.repeat(cells - n);
};

/**
 * Status line under the prompt, same format as Paul's terminal statusline:
 *   [Opus 5.5] | Shop.Auth git:(dev*)
 *   Context ███████░░░ 75% | Usage ██░░░░░░░░ 16% (resets in 3h 12m)
 * (sessions are listed at the top of the screen, not repeated here)
 */
export function StatusLine({ s, usage, width }: { s: Session; usage?: PlanUsage; width: number }) {
  const g = s.git;
  const dirty = g && g.staged + g.modified + g.untracked > 0;
  const mode = MODE_LABEL[s.permissionMode ?? 'default'];
  const pct = Math.round(s.contextPct);
  const ctxColor = pct >= 90 ? gb.red : pct >= 80 ? gb.orange : gb.yellow;
  return (
    <Box flexDirection="column" paddingLeft={2}>
      <Text wrap="truncate">
        <Text color={gb.green}>[{modelLabel(s.model)}] | </Text>
        <Text color={gb.yellow} underline>{s.repoName}</Text>
        {g ? <Text color={gb.purple}> git:({g.branch}{dirty ? '*' : ''})</Text> : null}
        {mode ? <Text color={gb.grey}> | <Text color={mode.color}>{mode.text}</Text></Text> : null}
      </Text>
      <Text wrap="truncate">
        <Text color={gb.grey}>Context </Text>
        <Text color={ctxColor}>{meter(pct)} {pct}%</Text>
        {usage ? (
          <>
            <Text color={gb.grey}> | Usage </Text>
            <Text color={gb.aqua}>{meter(usage.pct)} {Math.round(usage.pct)}%</Text>
            {usage.resetsAt ? <Text color={gb.grey}> (resets in {fmtDuration(usage.resetsAt - Date.now())})</Text> : null}
          </>
        ) : null}
      </Text>
    </Box>
  );
}
