import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const auditScript = fileURLToPath(new URL('./diff-policy-audit.mjs', import.meta.url));

test('CLI maps added lines to a spaced path and rejects a newly added skipIf', (context) => {
  const repository = mkdtempSync(join(tmpdir(), 'diff-policy-audit-'));
  context.after(() => rmSync(repository, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'Audit Fixture');
  git('config', 'user.email', 'audit-fixture@example.invalid');
  git('config', 'core.autocrlf', 'false');

  mkdirSync(join(repository, 'src'));
  const testFile = join(repository, 'src', 'space test.test.ts');
  writeFileSync(testFile, 'expect(1);\r\nexpect(2);\r\n');
  git('add', '.');
  git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');

  writeFileSync(testFile, 'expect(1);\r\nexpect(2);\r\nexpect(3);\r\n');
  git('add', '.');
  git('commit', '-m', 'clean assertion addition');
  const clean = spawnSync(process.execPath, [auditScript, `${base}...HEAD`], {
    cwd: repository,
    encoding: 'utf8',
  });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /Diff policy audit passed/);

  const skipCall = `${['it', 'skipIf'].join('.')}(true)("case", () => {});`;
  writeFileSync(testFile, `expect(1);\r\nexpect(2);\r\nexpect(3);\r\n${skipCall}\r\n`);
  git('add', '.');
  git('commit', '-m', 'add skipIf');
  const blocked = spawnSync(process.execPath, [auditScript, `${base}...HEAD`], {
    cwd: repository,
    encoding: 'utf8',
  });
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /new Vitest skip\/only\/todo\/xfail flag/);
});
