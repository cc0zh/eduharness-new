import assert from 'node:assert/strict';
import test from 'node:test';
import { auditChangedFiles } from './diff-policy-audit.mjs';

const file = (path, {
  status = 'M', oldText = '', newText = '', addedLines = [], binary = false,
} = {}) => ({ path, status, oldText, newText, addedLines, binary });

for (const line of [
  'it.skipIf(condition)("case", fn);',
  'describe.skipIf(condition)("suite", fn);',
  'test.concurrent.only("case", fn);',
  'test.concurrent.skip("case", fn);',
  'xit("case", fn);',
  'xdescribe("suite", fn);',
  'fit("case", fn);',
  'ctx.skip();',
  't.skip("reason");',
  'xfail',
  '.todo',
  'test.todo("case");',
  'test.fails("case", fn);',
]) {
  test(`rejects newly added ${line}`, () => {
    const addedLines = [line];
    const result = auditChangedFiles([file('src/example.test.ts', { newText: line, addedLines })]);
    assert.equal(result.clean, false, line);
  });
}

test('checks the new side of same-file moves and scans only added diff lines', () => {
  const moved = auditChangedFiles([file('src/example.test.ts', {
    oldText: "it.skip('old', fn);", newText: "describe.only('new', fn);",
    addedLines: ["describe.only('new', fn);"],
  })]);
  assert.equal(moved.clean, false, 'new focused test must be detected after a move');

  const contextOnly = auditChangedFiles([file('src/example.test.ts', {
    oldText: "it.skip('removed', fn);", newText: "it.skip('context', fn);\nexpect(1);",
    addedLines: ['expect(1);'],
  })]);
  assert.equal(contextOnly.clean, true, 'removed and unchanged test content is not added code');
});

for (const path of [
    'src/example.test.ts', 'src/example.test.tsx', 'src/example.test.mts',
    'src/example.test.cts', 'src/example.test.js', 'src/example.test.mjs', 'src/example.test.jsx',
    'src/example.spec.ts', 'src/example.spec.tsx', 'src/example.spec.mts',
    'src/example.spec.cts', 'src/example.spec.js', 'src/example.spec.mjs', 'src/example.spec.jsx',
    'src/__tests__/helper.ts', 'src/tests/helper.ts',
]) {
  test(`recognizes deleted test file ${path}`, () => {
    const result = auditChangedFiles([file(path, { status: 'D' })]);
    assert.match(result.findings.join('\n'), /deleted test file/, path);
  });
}

for (const path of [
  'src/example.test.ts', 'src/example.test.tsx', 'src/example.test.mts',
  'src/example.test.cts', 'src/example.test.js', 'src/example.test.mjs', 'src/example.test.jsx',
  'src/example.spec.ts', 'src/example.spec.tsx', 'src/example.spec.mts',
  'src/example.spec.cts', 'src/example.spec.js', 'src/example.spec.mjs', 'src/example.spec.jsx',
  'src/__tests__/helper.ts', 'src/tests/helper.ts',
]) {
  test(`checks assertions in test file ${path}`, () => {
    const result = auditChangedFiles([file(path, { oldText: 'expect(1);', newText: '' })]);
    assert.match(result.findings.join('\n'), /expect\( count decreased/, path);
  });
}

test('rejects a per-file expect decrease even when another test file gains expects', () => {
  const result = auditChangedFiles([
    file('src/a.test.ts', { oldText: 'expect(1);\nexpect(2);', newText: 'expect(1);' }),
    file('src/b.test.ts', { oldText: '', newText: 'expect(1);\nexpect(2);\nexpect(3);' }),
  ]);
  assert.match(result.findings.join('\n'), /expect\( count decreased/);
});

test('does not count expect text in line or block comments', () => {
  const result = auditChangedFiles([file('src/example.test.ts', {
    oldText: 'expect(1);\nexpect(2);',
    newText: 'expect(1);\n// expect(2);\n/* expect(3); */',
  })]);
  assert.match(result.findings.join('\n'), /expect\( count decreased/);
});

test('flags each suppression directive only when it appears on added code lines', () => {
  for (const directive of ['eslint-disable', '@ts-ignore', '@ts-expect-error', '@ts-nocheck', 'biome-ignore']) {
    const result = auditChangedFiles([file('src/example.ts', {
      newText: `// ${directive}`, addedLines: [`// ${directive}`],
    })]);
    assert.equal(result.clean, false, directive);
  }

  const unchanged = auditChangedFiles([file('src/example.ts', {
    oldText: '// eslint-disable\nconst value = 1;',
    newText: '// eslint-disable\nconst value = 2;',
    addedLines: ['const value = 2;'],
  })]);
  assert.equal(unchanged.clean, true, 'unchanged directive in context is not introduced');

  const moved = auditChangedFiles([file('src/example.ts', {
    oldText: '// @ts-ignore\nconst value = 1;',
    newText: 'const value = 1;\n// @ts-ignore',
    addedLines: ['// @ts-ignore'],
  })]);
  assert.equal(moved.clean, false, 'a suppression moved to an added line remains a new suppression');
});

test('does not scan markdown', () => {
  const result = auditChangedFiles([file('docs/example.md', {
    newText: 'eslint-disable\nit.skip("case", fn);',
    addedLines: ['eslint-disable', 'it.skip("case", fn);'],
  })]);
  assert.deepEqual(result, { clean: true, findings: [] });
});

test('excludes binary content even when it contains a test skip', () => {
  const result = auditChangedFiles([file('assets/example.test.ts', {
    binary: true, newText: 'it.skip("case", fn);', addedLines: ['it.skip("case", fn);'],
  })]);
  assert.deepEqual(result, { clean: true, findings: [] });
});

test('excludes the audit self-test script', () => {
  const result = auditChangedFiles([file('scripts/diff-policy-audit.selftest.mjs', {
    newText: "const example = 'it.skip( eslint-disable';",
    addedLines: ["const example = 'it.skip( eslint-disable';"],
  })]);
  assert.deepEqual(result, { clean: true, findings: [] });
});

test('excludes audit implementation, workflows, and lockfiles', () => {
  const flaggedText = 'it.skip("case"); eslint-disable';
  const result = auditChangedFiles([
    file('scripts/diff-policy-audit.mjs', { newText: flaggedText, addedLines: [flaggedText] }),
    file('.github/workflows/ci.test.ts', { newText: flaggedText, addedLines: [flaggedText] }),
    file('pnpm-lock.yaml', { newText: flaggedText, addedLines: [flaggedText] }),
  ]);
  assert.deepEqual(result, { clean: true, findings: [] });
});

test('allows a clean diff', () => {
  const result = auditChangedFiles([file('src/example.test.ts', {
    oldText: 'expect(1);\r\n', newText: 'expect(1);\nexpect(2);\n', addedLines: ['expect(2);'],
  })]);
  assert.deepEqual(result, { clean: true, findings: [] });
});
