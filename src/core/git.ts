import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type GitInfo = {
  branch: string;
  ahead: number;
  behind: number;
  staged: number;
  modified: number;
  untracked: number;
  lastCommit?: string;
  /** Name of the repo root folder (cwd may be a sub-folder). */
  root?: string;
};

export async function readGit(cwd: string): Promise<GitInfo | null> {
  try {
    const { stdout } = await run('git', ['status', '--porcelain=v2', '--branch'], { cwd, timeout: 3000 });
    const info: GitInfo = { branch: '?', ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0 };
    for (const line of stdout.split('\n')) {
      if (line.startsWith('# branch.head ')) info.branch = line.slice(14);
      else if (line.startsWith('# branch.ab ')) {
        const [a, b] = line.slice(12).split(' ');
        info.ahead = Math.abs(parseInt(a, 10));
        info.behind = Math.abs(parseInt(b, 10));
      } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
        const xy = line.split(' ')[1];
        if (xy[0] !== '.') info.staged++;
        if (xy[1] !== '.') info.modified++;
      } else if (line.startsWith('? ')) info.untracked++;
    }
    try {
      const { stdout: top } = await run('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 2000 });
      info.root = top.trim().split(/[\\/]/).pop();
    } catch { /* ignore */ }
    try {
      const { stdout: log } = await run('git', ['log', '-1', '--format=%h %s'], { cwd, timeout: 2000 });
      info.lastCommit = log.trim();
    } catch { /* empty repo */ }
    return info;
  } catch {
    return null;
  }
}
