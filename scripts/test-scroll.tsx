import React from 'react';
import { render } from 'ink-testing-library';
import { PassThrough } from 'node:stream';
import { SessionManager } from '../src/core/manager.js';
import { Session } from '../src/core/session.js';
import { RunManager } from '../src/core/runner.js';
import { App } from '../src/ui/App.js';
import { mouseAwareStdin, wheelBus } from '../src/core/mouse.js';

let fails = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++; };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const W = 60, H = 40;

// --- 1. mouse filter ---------------------------------------------------
const src = new PassThrough() as any; src.isTTY = true; src.setRawMode = () => {};
const wheel: number[] = []; const clicks: string[] = []; let passed = '';
const out = mouseAwareStdin(e => (e.type === 'wheel' ? wheel.push(e.dir) : clicks.push(`${e.x},${e.y}`)), src);
out.on('data', (d: Buffer) => passed += d.toString());
src.write('ab\x1b[<64;3;4M\x1b[<65;3;4Mc');
src.write('\x1b[<6'); src.write('4;1;1M'); // report split over two chunks
src.write('\x1b[<0;5;7M\x1b[<0;5;7m');       // click: press then release → one click
src.write('\x1b');                          // a real Esc must go through
await wait(20);
ok(JSON.stringify(wheel) === '[-1,1,-1]', `molette décodée : ${JSON.stringify(wheel)}`);
ok(JSON.stringify(clicks) === '["4,6"]', `clic décodé une fois, en 0-based : ${JSON.stringify(clicks)}`);
ok(passed === 'abc\x1b', `le reste passe intact : ${JSON.stringify(passed)}`);

// --- 2. scrolling --------------------------------------------------------
const cfg = { repos: [], repoRoots: [], permissionMode: 'default', autoAllow: [], mouse: true } as any;
const mgr = new SessionManager(cfg);
const s = mgr.add(new Session(process.cwd(), cfg, { offline: true, title: 'scroll' }));
for (let i = 1; i <= 25; i++) {
  s.lines.push({ kind: 'user', text: `Question ${i} avec un texte assez long pour passer à la ligne dans un terminal étroit de soixante colonnes` });
  s.lines.push({ kind: 'assistant', text: `Réponse **${i}** :\n- point \`a${i}\`\n- un mot-très-long-qui-ne-tient-pas-sur-une-seule-ligne-du-tout-${i}-xxxxxxxxxxxxxxxxxxxx\n\n## Titre ${i}` });
  s.lines.push({ kind: 'tool', id: `t${i}`, name: 'Read', summary: `src/file${i}.ts`, status: 'ok', result: `${i * 10} lignes lues` });
}
const { lastFrame, stdin } = render(<App mgr={mgr} runs={new RunManager()} repos={[]} fixedSize={{ columns: W, rows: H }} startView="session" />);
await wait(150);
const lines = () => (lastFrame() ?? '').split('\n');
const chat = (f: string[]) => { const a = f.findIndex(l => l.startsWith('── OUTILS')); return f.slice(3, a); }; // after sessions list (rule + 1 line + …)
const frame0 = lines();
ok(frame0.length === H, `hauteur totale respectée (${frame0.length}/${H})`);
ok(frame0.some(l => l.includes('Read(src/file25.ts)')), 'en bas au départ : dernier message visible');

stdin.write('\x1b[1;2A'); await wait(80); // Shift+↑ = 3 rows
const f1 = lines();
const c0 = chat(frame0), c1 = chat(f1);
// After scrolling 3 rows up, row r of the old view is now at row r+3 (minus the indicator line at the bottom).
// The bottom moves up exactly 3 rows; the indicator then takes the last row,
// so every remaining row is the old row shifted down by 2.
const n = c0.length;
const shifted = c1[n - 2] === c0[n - 4] && c0.slice(0, n - 3).every((l, r) => c1[r + 2] === l);
ok(shifted, 'Shift+↑ décale la vue d’exactement 3 lignes (hauteurs exactes)');
const btnRow = f1.findIndex(l => l.includes('↓ 3 lignes plus bas · revenir en bas'));
ok(btnRow > 0, 'bouton « ↓ 3 lignes plus bas · revenir en bas »');
const lead = f1[btnRow].length - f1[btnRow].trimStart().length, tail = f1[btnRow].length - f1[btnRow].trimEnd().length;
ok(Math.abs(lead - (W - f1[btnRow].trimEnd().length)) <= 3 || Math.abs(lead - tail) <= 1, `bouton centré (marges ${lead}/${W - f1[btnRow].trimEnd().length})`);
// Click outside the button: nothing; on the button: back to bottom.
wheelBus.emit('click', 0, btnRow); await wait(60);
ok(s.scroll === 3, 'clic à côté du bouton : ne fait rien');
wheelBus.emit('click', Math.floor(W / 2), btnRow - 1); await wait(60);
ok(s.scroll === 3, 'clic sur la ligne au-dessus : ne fait rien');
wheelBus.emit('click', Math.floor(W / 2), btnRow); await wait(100);
ok(s.scroll === 0 && !lines().some(l => l.includes('plus bas')), 'clic sur le bouton : retour tout en bas');
stdin.write('\x1b[1;2A'); await wait(80); // scroll back up 3 rows for the next checks

wheelBus.emit('wheel', -1); await wait(80);
ok(s.scroll === 6, `molette vers le haut : +3 lignes (scroll=${s.scroll})`);

stdin.write('\x1b[5~'); await wait(80);
const page = s.scroll - 6;
ok(page > 10, `PgUp : une page (${page} lignes)`);

// Content arriving while reading: the same lines stay on screen.
const before = chat(lines());
s.handle({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Nouveau message\nsur deux lignes' }] } } as any);
await wait(120);
const after = chat(lines());
ok(before.slice(0, -1).join('\n') === after.slice(0, -1).join('\n'), 'nouveau contenu pendant la lecture : la vue ne bouge pas');
ok(lines().some(l => l.includes('Nouveaux messages')), 'bouton « Nouveaux messages »');

stdin.write('\x1b[H'); await wait(80); // Home (input empty) → top
ok(lines().some(l => l.includes('Question 1 ')) && s.scroll === s.maxScroll, 'Début : tout en haut (Question 1 visible)');
stdin.write('\x1b[F'); await wait(80); // End → bottom
ok(s.scroll === 0 && lines().some(l => l.includes('sur deux lignes')), 'Fin : retour en bas, nouveau message visible');

// Typing then Home must move the cursor, not scroll.
stdin.write('\x1b[5~'); await wait(60); stdin.write('x'); await wait(60); const sc = s.scroll; stdin.write('\x1b[H'); await wait(60);
ok(s.scroll === sc, 'Début avec du texte saisi : ne fait pas défiler');
stdin.write('\x7f'); await wait(30); stdin.write('salut'); await wait(30); stdin.write('\r'); await wait(80);
ok(s.scroll === 0, 'envoyer un message ramène en bas');

// Sessions keep their own position.
const s2 = mgr.add(new Session(process.cwd(), cfg, { offline: true, title: 'autre' }));
await wait(60); mgr.focus(0); stdin.write('\x1b[5~'); await wait(60); const keep = s.scroll; mgr.focus(1); await wait(60); mgr.focus(0); await wait(60);
ok(s.scroll === keep && s2.scroll === 0, 'chaque session garde sa position');
console.log(fails ? `${fails} échec(s)` : 'tout est OK');
process.exit(fails ? 1 : 0);
