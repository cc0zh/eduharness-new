import assert from 'node:assert/strict';
import test from 'node:test';
import { auditChangedFiles } from './diff-policy-audit.mjs';

test('rejects newly added Vitest skip/only/todo/xfail flags', () => {
  for (const flag of ['skip', 'only', 'todo', 'xfail']) {
    const result = auditChangedFiles([{
      path: 'src/example.test.ts', status: 'M', oldText: '', newText: `it.${flag}('case', () => {});`,
    }]);
    assert.equal(result.clean, false, flag);
  }
  const replacement = auditChangedFiles([{
    path: 'src/example.test.ts', status: 'M', oldText: "it.skip('case', () => {});", newText: "describe.only('case', () => {});",
  }]);
  assert.equal(replacement.clean, false);
});

test('rejects new suppression comments', () => {
  for (const directive of ['eslint-disable', '@ts-ignore', '@ts-expect-error', '@ts-nocheck', 'biome-ignore']) {
    const result = auditChangedFiles([{
      path: 'src/example.ts', status: 'M', oldText: '', newText: `// ${directive}`,
    }]);
    assert.equal(result.clean, false, directive);
  }
});

test('rejects deleted test files and net decreases in expect calls across CRLF/LF edits', () => {
  assert.match(auditChangedFiles([{
    path: 'src/example.test.ts', status: 'D', oldText: 'expect(1);', newText: '',
  }]).findings.join('\n'), /deleted test file/);
  assert.match(auditChangedFiles([{
    path: 'src/example.test.ts', status: 'M', oldText: 'expect(1);\r\nexpect(2);', newText: 'expect(1);\n',
  }]).findings.join('\n'), /expect\( count decreased/);
  assert.match(auditChangedFiles([{
    path: '__tests__/root.test.ts', status: 'D', oldText: '', newText: '',
  }]).findings.join('\n'), /deleted test file/);
});

test('allows a clean diff and ignores excluded and binary files', () => {
  const result = auditChangedFiles([
    { path: 'src/example.test.ts', status: 'M', oldText: 'expect(1);\r\n', newText: 'expect(1);\nexpect(2);\n' },
    { path: '.github/workflows/ci.yml', status: 'M', newText: '// @ts-ignore' },
    { path: 'scripts/diff-policy-audit.selftest.mjs', status: 'M', newText: "const marker = 'eslint-disable';" },
    { path: 'assets/data.bin', status: 'M', binary: true, newText: 'skip' },
    { path: 'pnpm-lock.yaml', status: 'M', newText: 'eslint-disable' },
  ]);
  assert.deepEqual(result, { clean: true, findings: [] });
});
