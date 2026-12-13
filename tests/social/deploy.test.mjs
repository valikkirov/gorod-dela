import fs from 'node:fs';
import { expect, test } from 'vitest';
import { allowDeploy, changed, classify } from '../../scripts/deploy-guard.mjs';

const marketing = [
  'docs/adr/0011-social-journal.md', 'CHANGELOG.md', 'social/v2/worker.service.example',
  'social/v2/fixtures/demo.mp4', 'scripts/social/v2/worker.mjs', 'tests/social/a.test.mjs',
  '.github/workflows/social-v2.yml', '.gitignore', 'scripts/deploy-guard.mjs',
];
const env = { GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_SHA: 'new' };

test('A01 P0 and the first P0.1 merge including the guard cannot deploy the game', () => {
  expect(classify(marketing)).toBe(false);
  expect(classify([...marketing, '.github/workflows/deploy.yml'])).toBe(false);
  expect(classify(['.github/workflows/deploy.yml'])).toBe(false);
  expect(classify(['social/published.json'])).toBe(false);
  const deploy = fs.readFileSync('.github/workflows/deploy.yml', 'utf8');
  expect(deploy).toContain("needs.guard.outputs.deploy == 'true'");
  expect(deploy).toContain('node scripts/deploy-guard.mjs');
  expect(deploy).not.toContain("'tests/**'");
  const ci = fs.readFileSync('.github/workflows/social-v2.yml', 'utf8');
  expect(ci).toContain("'tests/social/**'");
  expect(ci).toContain("'.github/workflows/deploy.yml'");
  expect(ci).toContain("'scripts/deploy-guard.mjs'");
  expect(ci).not.toMatch(/secrets\.|schedule:|workflow_run:|--confirm-test|publish\.mjs|contents: write/);
  expect(ci).toContain('contents: read');
});

test('A01 game changes, mixed push, dependencies and build files still trigger deployment', () => {
  for (const file of ['src/main.ts', 'public/icon.png', 'index.html', 'package.json',
    'package-lock.json', 'vite.config.ts', 'tsconfig.json', 'tests/balance.test.ts', '.env.vk']) {
    expect(classify([file])).toBe(true);
    expect(allowDeploy(env, { before: 'old', after: 'new' }, () => [...marketing, file])).toBe(true);
  }
});

test('A01 unknown path, missing diff and incomplete revisions cannot silently authorize a deploy', () => {
  expect(() => classify(['src/main.ts', 'unknown/new'])).toThrow();
  expect(() => classify([])).toThrow();
  expect(() => changed('0'.repeat(40), 'a'.repeat(40))).toThrow();
  expect(() => allowDeploy(env, { after: 'new' }, () => { throw new Error('git unavailable'); })).toThrow();
  expect(allowDeploy(env, { after: 'different' })).toBe(false);
});

test('A01 manual deploy requires main, owner and explicit acknowledgement', () => {
  const manual = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'owner',
    GITHUB_TRIGGERING_ACTOR: 'owner', GITHUB_REPOSITORY_OWNER: 'owner' };
  const yes = { inputs: { confirm: 'DEPLOY-MAIN' } };
  expect(allowDeploy({ ...manual, GITHUB_REF: 'refs/heads/feature/social-autopost-v2' }, yes)).toBe(false);
  expect(allowDeploy({ ...manual, GITHUB_TRIGGERING_ACTOR: 'editor' }, yes)).toBe(false);
  expect(allowDeploy(manual, {})).toBe(false);
  expect(allowDeploy(manual, yes)).toBe(true);
});
