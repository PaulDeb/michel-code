import React, { useEffect, useRef, useState } from 'react';
import { Text, useInput } from 'ink';
import { theme } from './theme.js';

/**
 * Single-line input that ignores Ctrl/Alt shortcuts, so app hotkeys
 * (Ctrl+O, Alt+1…) never end up typed into the prompt.
 * Ctrl+A / Ctrl+E / Ctrl+U / Ctrl+K edit like a shell.
 */
export function PromptInput({ value, onChange, onSubmit, placeholder = '', focus = true, onEmptyKey }: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  placeholder?: string;
  focus?: boolean;
  /** Called for a printable key typed into an empty prompt; return true to swallow it (e.g. "?" for help). */
  onEmptyKey?: (input: string) => boolean;
}) {
  const [cursor, setCursor] = useState(value.length);
  // Value changed from outside (prefill, clear): cursor goes to the end.
  const own = useRef(value);
  useEffect(() => {
    if (value !== own.current) setCursor(value.length);
    own.current = value;
  }, [value]);
  const change = (v: string) => { own.current = v; onChange(v); };

  useInput((input, key) => {
    if (key.return) return onSubmit(value);
    if (key.ctrl) {
      if (input === 'a') return setCursor(0);
      if (input === 'e') return setCursor(value.length);
      if (input === 'u') { change(value.slice(cursor)); return setCursor(0); }
      if (input === 'k') return change(value.slice(0, cursor));
      return; // every other Ctrl+key belongs to the app
    }
    if (key.meta || key.escape || key.tab || key.upArrow || key.downArrow || key.pageUp || key.pageDown) return;
    if (key.leftArrow) return setCursor(c => Math.max(0, c - 1));
    if (key.rightArrow) return setCursor(c => Math.min(value.length, c + 1));
    if (key.home) return setCursor(0);
    if (key.end) return setCursor(value.length);
    if (key.backspace || key.delete) {
      if (cursor === 0) return;
      change(value.slice(0, cursor - 1) + value.slice(cursor));
      return setCursor(cursor - 1);
    }
    if (!input) return;
    if (!value && onEmptyKey?.(input)) return;
    const text = input.replace(/\r\n?/g, '\n').replace(/\n/g, ' '); // paste stays on one line
    change(value.slice(0, cursor) + text + value.slice(cursor));
    setCursor(cursor + text.length);
  }, { isActive: focus });

  if (!value) {
    return focus
      ? <Text><Text inverse>{placeholder[0] ?? ' '}</Text><Text color={theme.dim}>{placeholder.slice(1)}</Text></Text>
      : <Text color={theme.dim}>{placeholder}</Text>;
  }
  return (
    <Text>
      {value.slice(0, cursor)}
      {focus ? <Text inverse>{value[cursor] ?? ' '}</Text> : value[cursor] ?? ''}
      {value.slice(cursor + 1)}
    </Text>
  );
}
