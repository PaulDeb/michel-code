import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { summarizeTool, summarizeResult, type ChatLine, type Todo } from './session.js';

export type Transcript = {
  lines: ChatLine[];
  todos: Todo[];
  files: Map<string, number>;
  model?: string;
  contextTokens: number;
};

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

type Block = { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown; is_error?: boolean };

/** What a user turn looks like in the chat: typed text, a /command, a command output, or nothing. */
function userText(raw: string): ChatLine | null {
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!text || text.startsWith('Caveat:')) return null;
  const cmd = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (cmd) {
    const args = /<command-args>([^<]*)<\/command-args>/.exec(text)?.[1]?.trim();
    return { kind: 'user', text: `${cmd[1].startsWith('/') ? '' : '/'}${cmd[1]}${args ? ` ${args}` : ''}` };
  }
  const out = /<local-command-std(?:out|err)>([\s\S]*?)<\/local-command-std(?:out|err)>/.exec(text);
  if (out) return out[1].trim() ? { kind: 'info', text: out[1].trim() } : null;
  if (/^\[Request interrupted/.test(text)) return { kind: 'info', text: '— interrompu —' };
  if (text.startsWith('<')) return null; // other internal markup (bash-input, etc.)
  return { kind: 'user', text };
}

/**
 * Rebuilds what the chat showed from a Claude Code transcript
 * (~/.claude/projects/…/<session>.jsonl, read by getSessionMessages).
 * Sub-agent messages are skipped: only the main thread is shown.
 */
export function fromTranscript(messages: SessionMessage[]): Transcript {
  const t: Transcript = { lines: [], todos: [], files: new Map(), contextTokens: 0 };
  const tools = new Map<string, Extract<ChatLine, { kind: 'tool' }>>();
  for (const m of messages) {
    if (m.parent_tool_use_id) continue;
    const msg = m.message as { content?: string | Block[]; model?: string; usage?: Record<string, number> } | undefined;
    if (!msg) continue;
    if (m.type === 'assistant') {
      if (msg.model && !msg.model.startsWith('<')) t.model = msg.model;
      const u = msg.usage;
      if (u) t.contextTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
      for (const b of Array.isArray(msg.content) ? msg.content : []) {
        if (b.type === 'text' && b.text?.trim()) t.lines.push(msg.model === '<synthetic>' ? { kind: 'error', text: b.text } : { kind: 'assistant', text: b.text });
        if (b.type === 'tool_use' && b.id && b.name) {
          const input = b.input ?? {};
          const line: Extract<ChatLine, { kind: 'tool' }> = { kind: 'tool', id: b.id, name: b.name, summary: summarizeTool(b.name, input), status: 'running' };
          tools.set(b.id, line);
          t.lines.push(line);
          if (b.name === 'TodoWrite' && Array.isArray(input.todos)) t.todos = input.todos as Todo[];
          if (FILE_TOOLS.has(b.name)) {
            const f = String(input.file_path ?? input.notebook_path ?? '');
            if (f) t.files.set(f, (t.files.get(f) ?? 0) + 1);
          }
        }
      }
    } else if (m.type === 'user') {
      if (typeof msg.content === 'string') { const l = userText(msg.content); if (l) t.lines.push(l); continue; }
      const typed: string[] = [];
      for (const b of msg.content ?? []) {
        if (b.type === 'tool_result' && b.tool_use_id) {
          const line = tools.get(b.tool_use_id);
          if (line) { line.status = b.is_error ? 'error' : 'ok'; line.result = summarizeResult(line.name, b.content, !!b.is_error); }
        } else if (b.type === 'text' && b.text) typed.push(b.text);
      }
      if (typed.length) { const l = userText(typed.join('\n')); if (l) t.lines.push(l); }
    } else if (m.type === 'system') {
      const sys = m.message as { subtype?: string } | undefined;
      if (sys?.subtype === 'compact_boundary') t.lines.push({ kind: 'info', text: '— contexte compacté —' });
    }
  }
  // A tool still "running" at the end of a transcript was interrupted.
  for (const l of tools.values()) if (l.status === 'running') { l.status = 'error'; l.result = l.result ?? 'interrompu'; }
  return t;
}
