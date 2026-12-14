/**
 * The "Dépôts" view (Ctrl+Shift+G): for each project of a profile, links to its git host,
 * the last run of each of its pipelines, and its open pull requests.
 *
 * Sources, with the logins already on this machine (nothing to configure):
 *   - GitHub: the `gh` CLI (`gh pr list`, `gh run list`).
 *   - Azure DevOps: its REST API, with a token from `az account get-access-token` (kept in memory,
 *     renewed before it expires). One call per project for the PRs, one for the runs.
 *   - Other hosts (GitLab…): links only.
 */
import { execFile } from 'node:child_process';

export type PrInfo = {
  id: number; title: string; url: string; author: string; draft: boolean;
  mine: boolean; review: boolean; source?: string; target?: string; created?: string;
};
export type PipelineInfo = {
  name: string; status: 'ok' | 'warn' | 'failed' | 'running' | 'cancelled' | 'other';
  branch?: string; at?: string; runUrl?: string; url?: string;
  /** The host's own word when the status is 'other' (skipped, action_required, neutral…). */
  note?: string;
};
export type RepoInfo = {
  name: string; path: string; host: 'github' | 'azure' | 'gitlab' | 'other' | 'none';
  place?: string; webUrl?: string; prsUrl?: string; pipelinesUrl?: string;
  prs: PrInfo[]; pipelines: PipelineInfo[]; error?: string;
  /** The host gave only the first PRs: there are more than listed. */
  prsMore?: boolean;
};
export type ReposState = { repos: RepoInfo[]; at?: number; loading: boolean; errors: string[] };

const win = process.platform === 'win32';
function run(file: string, args: string[], cwd?: string, timeout = 30000): Promise<string> {
  return new Promise((res, rej) => execFile(file, args, { cwd, timeout, windowsHide: true, maxBuffer: 20e6 }, (err, out, errOut) => {
    if (err) rej(new Error((String(errOut || '').trim().split('\n').pop() || err.message).slice(0, 300))); else res(String(out));
  }));
}

// ── where a repo lives, from its origin remote ──
type Remote =
  | { host: 'github'; owner: string; repo: string }
  | { host: 'azure'; org: string; project: string; repo: string }
  | { host: 'gitlab'; web: string }
  | { host: 'other'; web?: string };
const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
export function parseRemote(url: string): Remote {
  const u = url.trim().replace(/\.git$/, '');
  let m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:)([^/]+)\/([^/]+)$/.exec(u);
  if (m) return { host: 'github', owner: m[1], repo: m[2] };
  m = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)$/.exec(u)
    ?? /^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(u);
  if (m) return { host: 'azure', org: dec(m[1]), project: dec(m[2]), repo: dec(m[3]) };
  m = /^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)$/.exec(u);
  if (m) return { host: 'azure', org: dec(m[1]), project: dec(m[2]), repo: dec(m[3]) };
  m = /^(?:https?:\/\/(?:[^@/]+@)?gitlab\.com\/|git@gitlab\.com:)(.+)$/.exec(u);
  if (m) return { host: 'gitlab', web: `https://gitlab.com/${m[1]}` };
  m = /^https?:\/\/(?:[^@/]+@)?(.+)$/.exec(u);
  return { host: 'other', web: m ? `https://${m[1]}` : undefined };
}
const azBase = (org: string, project: string) => `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}`;

// ── Azure DevOps ──
let azToken: { value: string; until: number; me: string } | undefined;
async function azureToken() {
  if (azToken && azToken.until - Date.now() > 5 * 60_000) return azToken;
  // 499b84ac-…: the application id of Azure DevOps, the resource the token is for.
  const args = ['account', 'get-access-token', '--resource', '499b84ac-1321-427f-aa17-267ca6975798', '-o', 'json'];
  const out = win ? await run('cmd.exe', ['/d', '/c', 'az', ...args], undefined, 60000) : await run('az', args, undefined, 60000);
  const t = JSON.parse(out) as { accessToken: string; expires_on?: number; expiresOn?: string };
  const claims = JSON.parse(Buffer.from(t.accessToken.split('.')[1] ?? '', 'base64url').toString() || '{}');
  const until = t.expires_on ? t.expires_on * 1000 : Date.parse(t.expiresOn ?? '') || Date.now() + 30 * 60_000;
  azToken = { value: t.accessToken, until, me: String(claims.upn ?? claims.unique_name ?? '').toLowerCase() };
  return azToken;
}
async function azGet(url: string, token: string) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Azure DevOps ${r.status} ${r.statusText}`);
  return r.json() as Promise<{ value?: any[] }>;
}
const azStatus = (b: any): PipelineInfo['status'] => b.status !== 'completed' ? 'running'
  : b.result === 'succeeded' ? 'ok' : b.result === 'partiallySucceeded' ? 'warn' : b.result === 'failed' ? 'failed' : b.result === 'canceled' ? 'cancelled' : 'other';
async function fillAzure(org: string, project: string, repos: { info: RepoInfo; repo: string }[]) {
  const tok = await azureToken();
  const base = azBase(org, project);
  const [prs, builds] = await Promise.all([
    azGet(`${base}/_apis/git/pullrequests?searchCriteria.status=active&$top=500&api-version=7.1`, tok.value),
    azGet(`${base}/_apis/build/builds?$top=500&queryOrder=queueTimeDescending&api-version=7.1`, tok.value),
  ]);
  for (const { info, repo } of repos) {
    const same = (n?: string) => (n ?? '').toLowerCase() === repo.toLowerCase();
    info.prs = (prs.value ?? []).filter(p => same(p.repository?.name)).map(p => ({
      id: p.pullRequestId, title: String(p.title ?? ''),
      url: `${base}/_git/${encodeURIComponent(repo)}/pullrequest/${p.pullRequestId}`,
      author: String(p.createdBy?.displayName ?? ''), draft: !!p.isDraft,
      mine: !!tok.me && String(p.createdBy?.uniqueName ?? '').toLowerCase() === tok.me,
      review: !!tok.me && (p.reviewers ?? []).some((r: any) => String(r.uniqueName ?? '').toLowerCase() === tok.me && !r.vote),
      source: String(p.sourceRefName ?? '').replace(/^refs\/heads\//, ''), target: String(p.targetRefName ?? '').replace(/^refs\/heads\//, ''),
      created: p.creationDate,
    }));
    // Builds come newest first: the first one seen for a pipeline is its last run.
    const seen = new Set<number>();
    info.pipelines = [];
    for (const b of builds.value ?? []) {
      if (!same(b.repository?.name) || b.repository?.type !== 'TfsGit' || seen.has(b.definition?.id)) continue;
      seen.add(b.definition?.id);
      info.pipelines.push({
        name: String(b.definition?.name ?? ''), status: azStatus(b),
        branch: String(b.sourceBranch ?? '').replace(/^refs\/heads\//, ''), at: b.finishTime ?? b.startTime ?? b.queueTime,
        runUrl: b._links?.web?.href, url: `${base}/_build?definitionId=${b.definition?.id}`, note: b.result ?? b.status,
      });
    }
  }
}

// ── GitHub ──
let ghMe: Promise<string> | undefined;
const GH_PR_LIMIT = 100;
const ghStatus = (r: any): PipelineInfo['status'] => r.status !== 'completed' ? 'running'
  : r.conclusion === 'success' ? 'ok' : ['failure', 'startup_failure', 'timed_out'].includes(r.conclusion) ? 'failed' : r.conclusion === 'cancelled' ? 'cancelled' : 'other';
async function fillGithub(info: RepoInfo, owner: string, repo: string) {
  ghMe ??= run('gh', ['api', 'user', '-q', '.login']).then(s => s.trim()).catch(() => '');
  const R = `${owner}/${repo}`;
  const [me, prs, runs] = await Promise.all([
    ghMe,
    run('gh', ['pr', 'list', '-R', R, '--state', 'open', '--limit', String(GH_PR_LIMIT), '--json', 'number,title,author,isDraft,url,headRefName,baseRefName,createdAt,reviewRequests']).then(JSON.parse),
    run('gh', ['run', 'list', '-R', R, '--limit', '60', '--json', 'workflowName,workflowDatabaseId,status,conclusion,headBranch,createdAt,url']).then(JSON.parse),
  ]);
  info.prs = (prs as any[]).map(p => ({
    id: p.number, title: String(p.title ?? ''), url: p.url, author: String(p.author?.login ?? ''), draft: !!p.isDraft,
    mine: !!me && p.author?.login === me, review: !!me && (p.reviewRequests ?? []).some((r: any) => r.login === me),
    source: p.headRefName, target: p.baseRefName, created: p.createdAt,
  }));
  info.prsMore = info.prs.length >= GH_PR_LIMIT;
  const seen = new Set<number>();
  info.pipelines = [];
  for (const r of runs as any[]) {
    if (seen.has(r.workflowDatabaseId)) continue;
    seen.add(r.workflowDatabaseId);
    info.pipelines.push({ name: String(r.workflowName ?? ''), status: ghStatus(r), branch: r.headBranch, at: r.createdAt, runUrl: r.url, url: `https://github.com/${R}/actions`, note: r.conclusion || r.status });
  }
}

// ── one pass over a profile's projects ──
const mine = (p: PrInfo) => (p.mine ? 0 : p.review ? 1 : 2);
async function collect(projects: { name: string; path: string }[]): Promise<ReposState> {
  const errors: string[] = [];
  const remotes = new Map<RepoInfo, Remote>();
  const repos: RepoInfo[] = await Promise.all(projects.map(async p => {
    const info: RepoInfo = { name: p.name, path: p.path, host: 'none', prs: [], pipelines: [] };
    const url = await run('git', ['remote', 'get-url', 'origin'], p.path, 10000).catch(() => '');
    if (!url.trim()) return info;
    const r = parseRemote(url);
    remotes.set(info, r);
    info.host = r.host;
    if (r.host === 'github') {
      info.webUrl = `https://github.com/${r.owner}/${r.repo}`;
      info.place = r.owner; info.prsUrl = `${info.webUrl}/pulls`; info.pipelinesUrl = `${info.webUrl}/actions`;
    } else if (r.host === 'azure') {
      const base = azBase(r.org, r.project);
      info.webUrl = `${base}/_git/${encodeURIComponent(r.repo)}`;
      info.place = `${r.org} / ${r.project}`; info.prsUrl = `${info.webUrl}/pullrequests?_a=active`; info.pipelinesUrl = `${base}/_build`;
    } else if (r.host === 'gitlab') {
      info.webUrl = r.web; info.place = 'GitLab'; info.prsUrl = `${r.web}/-/merge_requests`; info.pipelinesUrl = `${r.web}/-/pipelines`;
    } else info.webUrl = r.web;
    return info;
  }));
  // GitHub: per repo. Azure DevOps: per project, all its repos at once.
  const azure = new Map<string, { org: string; project: string; repos: { info: RepoInfo; repo: string }[] }>();
  const jobs: Promise<void>[] = [];
  for (const info of repos) {
    const r = remotes.get(info);
    if (r?.host === 'github') jobs.push(fillGithub(info, r.owner, r.repo).catch(e => { info.error = (e as Error).message; }));
    if (r?.host === 'azure') {
      const k = `${r.org}\n${r.project}`;
      if (!azure.has(k)) azure.set(k, { org: r.org, project: r.project, repos: [] });
      azure.get(k)!.repos.push({ info, repo: r.repo });
    }
  }
  for (const a of azure.values()) jobs.push(fillAzure(a.org, a.project, a.repos).catch(e => {
    const msg = (e as Error).message;
    errors.push(`Azure DevOps (${a.org} / ${a.project}) : ${msg}`);
    for (const x of a.repos) x.info.error = msg;
  }));
  await Promise.all(jobs);
  for (const r of repos) r.prs.sort((a, b) => mine(a) - mine(b) || String(b.created ?? '').localeCompare(String(a.created ?? '')));
  return { repos, at: Date.now(), loading: false, errors };
}

// ── cache per profile: the view gets what is known at once, and the update when it is ready ──
const cache = new Map<string, ReposState>();
const running = new Map<string, Promise<void>>();
export const STALE_MS = 2 * 60_000;
export function reposStatus(key: string, projects: { name: string; path: string }[], force: boolean, onUpdate: (s: ReposState) => void): ReposState {
  const known = cache.get(key);
  const fresh = known?.at && Date.now() - known.at < STALE_MS;
  if ((force || !fresh) && !running.has(key)) {
    running.set(key, collect(projects)
      .then(s => { cache.set(key, s); onUpdate(s); })
      .catch(e => { const s: ReposState = { repos: cache.get(key)?.repos ?? [], at: cache.get(key)?.at, loading: false, errors: [(e as Error).message] }; cache.set(key, s); onUpdate(s); })
      .finally(() => running.delete(key)));
  }
  return { repos: known?.repos ?? [], at: known?.at, errors: known?.errors ?? [], loading: running.has(key) };
}
