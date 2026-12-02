import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { PromptInput } from './PromptInput.js';
import type { SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import type { Repo } from '../core/config.js';
import { theme, truncate, ago } from './theme.js';
import { Rule } from './panels.js';

type PickerProps<T> = {
  title: string;
  items: T[];
  label: (t: T) => string;
  detail?: (t: T) => string;
  match: (t: T, q: string) => boolean;
  onPick: (t: T) => void;
  onCancel: () => void;
  width: number;
  rows: number;
  hint?: string;
};

/** Fuzzy-ish filterable list used for repos and history. */
export function Picker<T>({ title, items, label, detail, match, onPick, onCancel, width, rows, hint }: PickerProps<T>) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(t => words.every(w => match(t, w)));
  }, [items, q, match]);
  useEffect(() => setSel(0), [q]);

  useInput((_, key) => {
    if (key.escape) onCancel();
    else if (key.upArrow) setSel(i => Math.max(0, i - 1));
    else if (key.downArrow) setSel(i => Math.min(filtered.length - 1, i + 1));
  });

  const perItem = detail ? 2 : 1;
  const visible = Math.max(1, Math.floor((rows - 3) / perItem));
  const start = Math.max(0, Math.min(sel - Math.floor(visible / 2), filtered.length - visible));
  return (
    <Box flexDirection="column" height={rows}>
      <Rule title={title} right={`${filtered.length}/${items.length}`} width={width} />
      <Box>
        <Text color={theme.accent}>/ </Text>
        <PromptInput value={q} onChange={setQ} onSubmit={() => filtered[sel] && onPick(filtered[sel])} placeholder="filtrer…" />
      </Box>
      {filtered.slice(start, start + visible).map((t, k) => {
        const i = start + k;
        return (
          <Box key={i} flexDirection="column">
            <Text inverse={i === sel} wrap="truncate">{i === sel ? '› ' : '  '}{truncate(label(t), width - 6)}</Text>
            {detail ? <Text color={theme.dim} wrap="truncate">    {truncate(detail(t), width - 8)}</Text> : null}
          </Box>
        );
      })}
      <Box flexGrow={1} />
      <Text color={theme.dim}>{hint ?? '↑↓ naviguer · ⏎ choisir · Esc fermer'}</Text>
    </Box>
  );
}

export function RepoPicker(p: { repos: Repo[]; onPick: (r: Repo) => void; onCancel: () => void; width: number; rows: number }) {
  return (
    <Picker
      title="NOUVELLE SESSION · choisir un repo"
      items={p.repos}
      label={r => r.name}
      detail={r => r.path}
      match={(r, w) => r.name.toLowerCase().includes(w) || r.path.toLowerCase().includes(w)}
      onPick={p.onPick}
      onCancel={p.onCancel}
      width={p.width}
      rows={p.rows}
    />
  );
}

export function HistoryPicker(p: { load: () => Promise<SDKSessionInfo[]>; onPick: (s: SDKSessionInfo) => void; onCancel: () => void; width: number; rows: number }) {
  const [items, setItems] = useState<SDKSessionInfo[] | null>(null);
  useEffect(() => { p.load().then(setItems).catch(() => setItems([])); }, []);
  if (!items) return <Text color={theme.dim}>Chargement de l’historique…</Text>;
  const repo = (s: SDKSessionInfo) => (s.cwd ?? '').split(/[\\/]/).pop() ?? '';
  return (
    <Picker
      title="HISTORIQUE · reprendre une session"
      items={items}
      label={s => `${repo(s)} · ${s.customTitle ?? s.summary ?? s.firstPrompt ?? s.sessionId}`}
      detail={s => `${ago(s.lastModified)} · ${s.gitBranch ?? ''} · ${(s.firstPrompt ?? '').replace(/\s+/g, ' ')}`}
      match={(s, w) => [s.summary, s.customTitle, s.firstPrompt, s.cwd, s.gitBranch, s.tag].some(x => x?.toLowerCase().includes(w))}
      onPick={p.onPick}
      onCancel={p.onCancel}
      width={p.width}
      rows={p.rows}
      hint="mots-clés: repo, branche, prompt… · ⏎ réactiver · Esc"
    />
  );
}
