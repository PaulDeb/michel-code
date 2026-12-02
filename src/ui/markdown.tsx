import React from 'react';
import { Box, Text } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { theme } from './theme.js';

/** Inline: **bold**, `code`, *italic*. */
function inline(s: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<Text key={`${key}-${k++}`} bold>{t.slice(2, -2)}</Text>);
    else if (t.startsWith('`')) out.push(<Text key={`${key}-${k++}`} color={theme.code}>{t.slice(1, -1)}</Text>);
    else out.push(<Text key={`${key}-${k++}`} italic>{t.slice(1, -1)}</Text>);
    last = m.index + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/** Light markdown renderer, close to what the CLI shows. */
export function Markdown({ text }: { text: string }) {
  let inCode = false;
  const rows = text.replace(/\n+$/, '').split('\n').map((line, i) => {
    if (/^\s*```/.test(line)) { inCode = !inCode; return null; }
    if (inCode) return <Text key={i} color={theme.code}>{line || ' '}</Text>;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) return <Text key={i} bold>{inline(h[2], `h${i}`)}</Text>;
    const li = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (li) return <Text key={i}>{li[1]}• {inline(li[2], `l${i}`)}</Text>;
    if (/^\s*[-*_]{3,}\s*$/.test(line)) return <Text key={i} color={theme.dim}>───</Text>;
    return <Text key={i}>{line ? inline(line, `p${i}`) : ' '}</Text>;
  });
  return <Box flexDirection="column">{rows}</Box>;
}

/** Rows `text` takes in an Ink <Text> of `width` columns (same wrapping as Ink). */
export function textRows(text: string, width: number) {
  return wrapAnsi(text, Math.max(1, width), { trim: false, hard: true }).split('\n').length;
}

/** The plain text of each line exactly as <Markdown> renders it. */
function renderedLines(text: string): string[] {
  let inCode = false;
  const out: string[] = [];
  for (const line of text.replace(/\n+$/, '').split('\n')) {
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) { out.push(line || ' '); continue; }
    const plain = (t: string) => t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\*([^*\s][^*]*)\*/g, '$1');
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (h) out.push(plain(h[2]));
    else if (li) out.push(`${li[1]}• ${plain(li[2])}`);
    else if (/^\s*[-*_]{3,}\s*$/.test(line)) out.push('───');
    else out.push(line ? plain(line) : ' ');
  }
  return out;
}

/** Rows the markdown will take once wrapped at `width` columns. */
export function markdownHeight(text: string, width: number) {
  return renderedLines(text).reduce((a, l) => a + textRows(l, width), 0);
}
