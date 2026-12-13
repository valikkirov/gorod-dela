import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The main push may include the workflow change itself. Renames are inspected as
// delete + add so that moving a game file into an ignored directory cannot hide it.
export function classify(paths) {
  if (!paths?.length) throw new Error('Empty or missing push diff');
  let build = false;
  for (const file of paths) {
    if (/^(art-src|scripts|social|server|tests\/social)\//.test(file) || file.endsWith('.md') ||
        file === '.gitignore' || /^\.github\/workflows\/(api|cert|deploy|dns-check|preview|social|social-v2)\.yml$/.test(file)) continue;
    if (/^(src|public|tests|tools)\//.test(file) ||
        /^(index\.html|package(-lock)?\.json|tsconfig(\.[\w-]+)?\.json|vite\.config\.[cm]?[jt]s|\.env\.[\w-]+)$/.test(file)) {
      build = true;
    } else {
      throw new Error('Unclassified change, manual review required');
    }
  }
  return build;
}

export function changed(before, after) {
  for (const ref of [before, after]) {
    if (!/^[0-9a-f]{40}$/.test(ref) || /^0+$/.test(ref)) throw new Error('Missing push revision');
  }
  const bytes = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', before, after, '--']);
  const names = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!names.endsWith('\0')) throw new Error('Incomplete push diff');
  return names.slice(0, -1).split('\0');
}

export function allowDeploy(env, event, diff = changed) {
  if (env.GITHUB_REF !== 'refs/heads/main') return false;
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    return event.inputs?.confirm === 'DEPLOY-MAIN' && Boolean(env.GITHUB_REPOSITORY_OWNER) &&
      env.GITHUB_ACTOR === env.GITHUB_REPOSITORY_OWNER && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_REPOSITORY_OWNER;
  }
  if (env.GITHUB_EVENT_NAME !== 'push' || event.after !== env.GITHUB_SHA || event.deleted) return false;
  return classify(diff(event.before, event.after));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const deploy = allowDeploy(process.env, event);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'deploy=' + deploy + '\n');
}
