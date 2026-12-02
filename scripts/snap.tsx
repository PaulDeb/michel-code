/** Prints a frame of the offline demo: `npx tsx scripts/snap.tsx [help|history]` */
import { render } from 'ink-testing-library';
import { demoElement } from '../src/demo.js';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const { lastFrame, stdin } = render(demoElement({ columns: Number(process.env.COLS ?? 72), rows: Number(process.env.ROWS ?? 62) }));
await wait(300);
if (process.argv[2] === 'history') { stdin.write('\x12'); await wait(300); }
if (process.argv[2]?.startsWith('next')) { stdin.write('\x0f'); await wait(300); }
if (process.argv[2] === 'next2') { stdin.write('\x0f'); await wait(300); }
if (process.argv[2] === 'help') { stdin.write('?'); await wait(300); }
process.stdout.write(lastFrame() ?? '');
process.exit(0);
