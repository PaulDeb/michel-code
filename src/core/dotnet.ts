import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, basename, resolve, relative } from 'node:path';

/** One way to start a project: a `commandName: "Project"` profile of launchSettings.json. */
export type LaunchTarget = {
  id: string;               // csproj path + profile, unique
  solution?: string;        // .sln / .slnx file name, when found through one
  project: string;          // project name (csproj file name)
  csproj: string;           // absolute path
  profile: string;
  environment?: string;     // ASPNETCORE_ENVIRONMENT / DOTNET_ENVIRONMENT of the profile
  urls?: string;            // applicationUrl
};

const SKIP = new Set(['bin', 'obj', 'node_modules', '.git', '.vs', '.idea', 'packages', 'TestResults']);

/** JSON as written by Visual Studio: BOM, // and /* comments, trailing commas. */
export function parseLooseJson(text: string): unknown {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n ?? ''; i++; }
      else if (c === '"') inStr = false;
    } else if (c === '"') { inStr = true; out += c; }
    else if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; }
    else if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; }
    else out += c;
  }
  return JSON.parse(out.replace(/^﻿/, '').replace(/,(\s*[}\]])/g, '$1'));
}

/** .sln / .slnx files under `root` (a few levels deep, skipping build folders). */
export async function findSolutions(root: string, depth = 3): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, d: number) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isFile() && /\.slnx?$/i.test(e.name)) found.push(join(dir, e.name));
      else if (e.isDirectory() && d < depth && !SKIP.has(e.name) && !e.name.startsWith('.')) await walk(join(dir, e.name), d + 1);
    }
  };
  await walk(root, 0);
  return found;
}

/** Absolute .csproj paths referenced by a solution (classic .sln or XML .slnx). */
export async function solutionProjects(sln: string): Promise<string[]> {
  const text = await readFile(sln, 'utf8');
  const rels = /\.slnx$/i.test(sln)
    ? [...text.matchAll(/<Project\s[^>]*Path="([^"]+\.csproj)"/gi)].map(m => m[1])
    : [...text.matchAll(/^Project\("\{[^}]+\}"\)\s*=\s*"[^"]*",\s*"([^"]+\.csproj)"/gim)].map(m => m[1]);
  return rels.map(r => resolve(dirname(sln), r.replace(/\\/g, '/')));
}

/** Runnable profiles of one project (commandName "Project" only: what `dotnet run` can start). */
export async function projectTargets(csproj: string, solution?: string): Promise<LaunchTarget[]> {
  const file = join(dirname(csproj), 'Properties', 'launchSettings.json');
  if (!existsSync(file)) return [];
  let json: { profiles?: Record<string, Record<string, unknown>> };
  try { json = parseLooseJson(await readFile(file, 'utf8')) as typeof json; } catch { return []; }
  const project = basename(csproj).replace(/\.csproj$/i, '');
  return Object.entries(json.profiles ?? {})
    .filter(([, p]) => p.commandName === 'Project')
    .map(([name, p]) => {
      const env = (p.environmentVariables ?? {}) as Record<string, string>;
      return {
        id: `${csproj}::${name}`,
        solution: solution && basename(solution),
        project,
        csproj,
        profile: name,
        environment: env.ASPNETCORE_ENVIRONMENT ?? env.DOTNET_ENVIRONMENT,
        urls: typeof p.applicationUrl === 'string' ? p.applicationUrl : undefined,
      };
    });
}

/**
 * Every launch target of a repo. Projects come from its solutions; when a
 * project is in several (.sln and .slnx side by side), it is listed once.
 */
export async function discoverTargets(root: string): Promise<LaunchTarget[]> {
  const slns = (await findSolutions(root)).sort((a, b) => (/\.slnx$/i.test(a) ? -1 : 1) - (/\.slnx$/i.test(b) ? -1 : 1));
  const seen = new Set<string>();
  const targets: LaunchTarget[] = [];
  for (const sln of slns) {
    let projects: string[] = [];
    try { projects = await solutionProjects(sln); } catch { continue; }
    for (const p of projects) {
      if (seen.has(p) || !existsSync(p)) continue;
      seen.add(p);
      targets.push(...await projectTargets(p, relative(root, sln) || basename(sln)));
    }
  }
  return targets;
}

export const isDotnetRepo = async (root: string) => (await findSolutions(root, 2)).length > 0;
