import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const auditScript = fileURLToPath(new URL('./diff-policy-audit.mjs', import.meta.url));

function fixture(context) {
  const repository = mkdtempSync(join(tmpdir(), 'diff-policy-audit-'));
  context.after(() => rmSync(repository, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'Audit Fixture');
  git('config', 'user.email', 'audit-fixture@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.quotePath', 'true');
  mkdirSync(join(repository, 'src'));
  const commit = (message) => {
    git('add', '.');
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const audit = (base) => spawnSync(process.execPath, [auditScript, `${base}...HEAD`], {
    cwd: repository,
    encoding: 'utf8',
  });
  return { repository, commit, audit };
}

const skipCall = `${['it', 'skipIf'].join('.')}(true)("case", () => {});`;

test('CLI maps added lines to a spaced path and rejects a newly added skipIf', (context) => {
  const { repository, commit, audit } = fixture(context);
  const testFile = join(repository, 'src', 'space test.test.ts');
  writeFileSync(testFile, 'expect(1);\r\nexpect(2);\r\n');
  const base = commit('base');

  writeFileSync(testFile, 'expect(1);\r\nexpect(2);\r\nexpect(3);\r\n');
  commit('clean assertion addition');
  const clean = audit(base);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /Diff policy audit passed/);

  writeFileSync(testFile, `expect(1);\r\nexpect(2);\r\nexpect(3);\r\n${skipCall}\r\n`);
  commit('add skipIf');
  const blocked = audit(base);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /new Vitest .* flag: src\/space test\.test\.ts/);
});

test('CLI reports both assertion loss and added flags at a Unicode path', (context) => {
  const { repository, commit, audit } = fixture(context);
  const testFile = join(repository, 'src', '课程 测试.test.ts');
  writeFileSync(testFile, 'expect(1);\nexpect(2);\n');
  const base = commit('base');

  writeFileSync(testFile, `expect(1);\n${skipCall}\n`);
  commit('remove assertion and add skipIf');
  const blocked = audit(base);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /count decreased by 1: src\/课程 测试\.test\.ts/);
  assert.match(blocked.stderr, /new Vitest .* flag: src\/课程 测试\.test\.ts/);
});

test('CLI reports deleted tests and added flags despite a new binary attribute', (context) => {
  const { repository, commit, audit } = fixture(context);
  const deletedTest = join(repository, 'src', 'deleted.test.ts');
  const changedTest = join(repository, 'src', 'changed.test.ts');
  writeFileSync(deletedTest, 'expect(1);\n');
  writeFileSync(changedTest, 'expect(2);\n');
  const base = commit('base');

  writeFileSync(join(repository, '.gitattributes'), '*.test.ts binary\n');
  unlinkSync(deletedTest);
  writeFileSync(changedTest, `expect(2);\n${skipCall}\n`);
  commit('mark tests binary, delete one and modify another');
  const blocked = audit(base);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /deleted test file: src\/deleted\.test\.ts/);
  assert.match(blocked.stderr, /new Vitest .* flag: src\/changed\.test\.ts/);
});

test('CLI audits assertion loss and added code lines in NUL-containing files', (context) => {
  const { repository, commit, audit } = fixture(context);
  const testFile = join(repository, 'src', 'with-nul.test.ts');
  const codeFile = join(repository, 'src', 'with-nul.ts');
  writeFileSync(testFile, '// \0\nexpect(1);\n');
  writeFileSync(codeFile, '// \0\nexport const value = 1;\n');
  const base = commit('base');

  writeFileSync(testFile, '// \0\n');
  const directive = ['@ts', 'ignore'].join('-');
  writeFileSync(codeFile, `// \0\n// ${directive}\nexport const value = 2;\n`);
  commit('change NUL-containing files');
  const blocked = audit(base);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /count decreased by 1: src\/with-nul\.test\.ts/);
  assert.match(blocked.stderr, /new suppression comment .*: src\/with-nul\.ts/);
});
