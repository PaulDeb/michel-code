import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { Run, RunManager, RunStatus } from '../core/runner.js';
import { discoverTargets, type LaunchTarget } from '../core/dotnet.js';
import { Picker } from './pickers.js';
import { Rule } from './panels.js';
import { theme, truncate } from './theme.js';

export const runIcon: Record<RunStatus, { icon: string; color: string; text: string }> = {
  building: { icon: '◌', color: 'yellow', text: 'build' },
  running: { icon: '●', color: 'green', text: 'en cours' },
  stopping: { icon: '◌', color: 'gray', text: 'arrêt…' },
  stopped: { icon: '○', color: 'gray', text: 'arrêté' },
  failed: { icon: '✕', color: 'red', text: 'échec' },
};

const shortUrl = (u?: string) => u?.split(';')[0].replace(/^https?:\/\/(localhost|127\.0\.0\.1|\[::\]|0\.0\.0\.0)/, '');

/** Compact list under the sessions: one line per launched app. */
export function RunsPanel({ runs, width }: { runs: RunManager; width: number }) {
  if (!runs.runs.length) return null;
  const alive = runs.runs.filter(r => r.alive).length;
  const shown = runs.runs.slice(-4);
  const head = (r: Run) => {
    const env = r.target.environment;
    return `${r.label}${env && !r.target.profile.toLowerCase().includes(env.toLowerCase()) ? ` (${env})` : ''}`;
  };
  const url = (r: Run) => shortUrl(r.listening[0] ?? r.target.urls) ?? '';
  const headW = Math.min(Math.floor(width * 0.5), Math.max(...shown.map(r => head(r).length))) + 2;
  const urlW = Math.max(0, ...shown.map(r => url(r).length));
  return (
    <Box flexDirection="column">
      <Rule title="RUN" right={`${alive} actifs · ^P logs · ^L lancer`} width={width} />
      {shown.map(r => {
        const st = runIcon[r.status];
        return (
          <Box key={r.target.id} width={width}>
            <Box width={2} flexShrink={0}><Text color={st.color}>{st.icon}</Text></Box>
            <Box width={headW} flexShrink={0}><Text bold={r.alive} color={r.alive ? undefined : theme.dim} wrap="truncate">{head(r)}</Text></Box>
            {urlW ? <Box width={urlW + 2} flexShrink={0}><Text color={theme.code}>{url(r)}</Text></Box> : null}
            <Box flexGrow={1} flexShrink={1}>
              <Text color={r.status === 'failed' ? theme.err : theme.dim} wrap="truncate">{r.status === 'running' ? r.lastLine.trim() : st.text}</Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

/** Ctrl+L: pick "project › launch profile" among the solutions of the active repo. */
export function LaunchPicker({ cwd, runs, onPick, onCancel, width, rows }: {
  cwd: string; runs: RunManager; onPick: (t: LaunchTarget) => void; onCancel: () => void; width: number; rows: number;
}) {
  const [items, setItems] = useState<LaunchTarget[] | null>(null);
  useEffect(() => { discoverTargets(cwd).then(setItems).catch(() => setItems([])); }, [cwd]);
  useInput((_, key) => { if (key.escape && items && !items.length) onCancel(); });
  if (!items) return <Text color={theme.dim}>Recherche des solutions .NET…</Text>;
  if (!items.length) return (
    <Box flexDirection="column">
      <Rule title="LANCER" width={width} />
      <Text color={theme.dim}>Aucun profil « Project » trouvé : pas de .sln/.slnx, ou pas de Properties/launchSettings.json dans ce repo.</Text>
      <Text color={theme.dim}>Esc pour fermer</Text>
    </Box>
  );
  const state = (t: LaunchTarget) => {
    const r = runs.find(t);
    return r?.alive ? `${runIcon[r.status].icon} ${runIcon[r.status].text} · ⏎ relance  ` : '';
  };
  return (
    <Picker
      title="LANCER · projet › profil"
      items={items}
      label={t => `${t.project} › ${t.profile}${t.environment ? `  (${t.environment})` : ''}`}
      detail={t => `${state(t)}${t.urls ?? 'pas d’URL'} · ${t.solution ?? ''}`}
      match={(t, w) => [t.project, t.profile, t.environment, t.urls, t.solution].some(x => x?.toLowerCase().includes(w))}
      onPick={onPick}
      onCancel={onCancel}
      width={width}
      rows={rows}
      hint="filtre : projet, profil, env… · ⏎ lancer · Esc"
    />
  );
}

/** Ctrl+P: the launched apps and the logs of the selected one. */
export function RunsOverlay({ runs, width, rows, onClose, onLaunch, onSendToClaude }: {
  runs: RunManager; width: number; rows: number; onClose: () => void; onLaunch: () => void; onSendToClaude: (r: Run) => void;
}) {
  const [sel, setSel] = useState(Math.max(0, runs.runs.length - 1));
  const run = runs.runs[Math.min(sel, runs.runs.length - 1)];
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'p')) return onClose();
    if (key.ctrl && input === 'l') return onLaunch();
    if (key.upArrow) return setSel(i => Math.max(0, i - 1));
    if (key.downArrow) return setSel(i => Math.min(runs.runs.length - 1, i + 1));
    if (!run) return;
    if (input === 's') void run.stop();
    if (input === 'r') void run.restart();
    if (input === 'x') { runs.remove(run); setSel(i => Math.max(0, i - 1)); }
    if (input === 'c') onSendToClaude(run);
  });
  const listH = Math.min(runs.runs.length, 5);
  const logRows = Math.max(3, rows - listH - 4);
  return (
    <Box flexDirection="column" height={rows}>
      <Rule title="RUN" right={`${runs.runs.length} applis`} width={width} />
      {!runs.runs.length && <Text color={theme.dim}>Rien n’est lancé. Ctrl+L pour lancer un projet.</Text>}
      {runs.runs.map((r, i) => {
        const st = runIcon[r.status];
        return (
          <Text key={r.target.id} inverse={i === sel} wrap="truncate">
            {i === sel ? '❯ ' : '  '}<Text color={st.color}>{st.icon}</Text> {r.label}
            <Text color={theme.dim}> {r.target.environment ?? ''} · {st.text}{r.listening.length ? ` · ${r.listening.join(' ')}` : ''}</Text>
          </Text>
        );
      })}
      {run && (
        <>
          <Rule title={`LOGS · ${truncate(run.label, 30)}`} right={truncate(run.logFile, Math.max(10, width - 45))} width={width} color={theme.code} />
          <Box flexDirection="column" height={logRows} overflow="hidden" justifyContent="flex-end">
            {run.lines.slice(-logRows).map((l, i) => (
              <Text key={i} wrap="truncate" color={/\b(fail|error|exception|crit)\b|✕/i.test(l) ? theme.err : /\bwarn\b/i.test(l) ? theme.warn : undefined}>{l || ' '}</Text>
            ))}
          </Box>
        </>
      )}
      <Text color={theme.dim} wrap="truncate">↑↓ appli · s stop · r restart · x retirer · c envoyer à Claude · ^L lancer · Esc</Text>
    </Box>
  );
}
