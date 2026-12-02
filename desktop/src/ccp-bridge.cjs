#!/usr/bin/env node
/**
 * Bridge between Claude Code and the Michel Code desktop app.
 *
 * Claude Code runs this script (declared through --settings) as:
 *   node ccp-bridge.cjs statusline   → status line: forwards the JSON to the app,
 *                                       then prints the user's own status line
 *   node ccp-bridge.cjs hook         → hooks: forwards the event to the app, prints nothing
 *
 * It must never disturb Claude Code: no stdout for hooks (stdout of some hooks
 * becomes context for Claude), always exit 0, short network timeout.
 * The app's address comes from the environment of the terminal it started.
 */
'use strict';
const http = require('node:http');
const { spawn } = require('node:child_process');

const kind = process.argv[2] === 'statusline' ? 'statusline' : 'hook';
const { CCP_PORT, CCP_TOKEN, CCP_TAB, CCP_ORIG_STATUSLINE } = process.env;

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', main);

function send(data) {
  return new Promise(resolve => {
    if (!CCP_PORT) return resolve();
    const body = JSON.stringify({ tab: CCP_TAB, kind, data });
    const req = http.request({
      host: '127.0.0.1', port: Number(CCP_PORT), path: '/event', method: 'POST', timeout: 800,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-ccp-token': CCP_TOKEN || '' },
    }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', resolve);
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end(body);
  });
}

/**
 * Same shell as Claude Code: on Windows it runs status lines with Git Bash,
 * so a bash status line (`~/.claude/statusline.sh`…) must not go to cmd.exe.
 */
function shell() {
  if (process.platform !== 'win32') return true;
  const fs = require('node:fs');
  const candidates = [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    `${process.env.ProgramFiles || 'C:\\Program Files'}\\Git\\bin\\bash.exe`,
    `${process.env.LOCALAPPDATA || ''}\\Programs\\Git\\bin\\bash.exe`,
  ];
  return candidates.find(p => p && fs.existsSync(p)) || true;
}

async function main() {
  let data = null;
  try { data = JSON.parse(input); } catch { /* keep null */ }
  const sent = send(data);
  if (kind === 'statusline' && CCP_ORIG_STATUSLINE) {
    // Keep the user's own status line in the terminal: same input, its output as ours.
    const child = spawn(CCP_ORIG_STATUSLINE, { shell: shell(), stdio: ['pipe', 'inherit', 'ignore'] });
    child.on('error', () => {});
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    await new Promise(r => child.on('close', r));
  }
  await sent;
  process.exit(0);
}
