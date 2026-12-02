import { PassThrough } from 'node:stream';

/** SGR mouse report: ESC [ < button ; x ; y (M|m). Buttons 64/65 are the wheel. */
const MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
const PARTIAL = /\x1b(\[(<[\d;]*)?)?$/;

export const MOUSE_ON = '\x1b[?1000h\x1b[?1006h';   // button tracking + SGR encoding
export const MOUSE_OFF = '\x1b[?1000l\x1b[?1006l';

/**
 * Ink drops mouse sequences, so the wheel never reaches useInput.
 * This stream sits between the real stdin and Ink: it extracts wheel events
 * and forwards everything else untouched.
 */
export type MouseEvent = { type: 'wheel'; dir: 1 | -1 } | { type: 'click'; x: number; y: number };

export function mouseAwareStdin(onMouse: (e: MouseEvent) => void, source: NodeJS.ReadStream = process.stdin) {
  const out = new PassThrough() as PassThrough & {
    isTTY: boolean; setRawMode: (m: boolean) => unknown; ref: () => unknown; unref: () => unknown;
  };
  out.isTTY = !!source.isTTY;
  out.setRawMode = (m: boolean) => { source.setRawMode?.(m); return out; };
  out.ref = () => { source.ref(); return out; };
  out.unref = () => { source.unref(); return out; };

  let pending = '';
  source.on('data', (chunk: Buffer | string) => {
    let text = pending + chunk.toString();
    pending = '';
    text = text.replace(MOUSE, (_, btn: string, x: string, y: string, kind: string) => {
      const b = Number(btn);
      if (b === 64) onMouse({ type: 'wheel', dir: -1 });      // wheel up → older content
      else if (b === 65) onMouse({ type: 'wheel', dir: 1 });  // wheel down
      // Left button released: a click. Coordinates are 1-based → 0-based.
      else if (b === 0 && kind === 'm') onMouse({ type: 'click', x: Number(x) - 1, y: Number(y) - 1 });
      return '';
    });
    // A mouse report cut between two chunks: keep its start for the next one.
    const m = PARTIAL.exec(text);
    if (m && m[0].startsWith('\x1b[<')) { pending = m[0]; text = text.slice(0, m.index); }
    if (text) out.write(text);
  });
  return out;
}

import { EventEmitter } from 'node:events';
/** Mouse events from mouseAwareStdin: 'wheel' (dir) and 'click' (x, y, 0-based). */
export const wheelBus = new EventEmitter();
export const emitMouse = (e: MouseEvent) => (e.type === 'wheel' ? wheelBus.emit('wheel', e.dir) : wheelBus.emit('click', e.x, e.y));
