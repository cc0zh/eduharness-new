import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const suppressionPatterns = [
  /eslint-disable\b/gi,
  /@ts-ignore\b/gi,
  /@ts-expect-error\b/gi,
  /@ts-nocheck\b/gi,
  /biome-ignore\b/gi,
];
const testFlagPatterns = [
  /\b(?:it|test|describe|suite|spec)\s*\.\s*skip\b/g,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*only\b/g,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*todo\b/g,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*(?:xfail|fails)\b/g,
];
const testFile = (path) => /\.(?:test|spec)\.ts$/.test(path) || /(^|\/)__tests__(\/|$)/.test(path);

function occurrences(text, pattern) {
  return [...text.matchAll(new RegExp(pattern.source, pattern.flags))].length;
}

function isExcluded(path) {
  const basename = path.slice(path.lastIndexOf('/') + 1);
  return path.startsWith('.github/workflows/') ||
    path === 'scripts/diff-policy-audit.mjs' ||
    path === 'scripts/diff-policy-audit.selftest.mjs' ||
    /^(?:pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/.test(basename);
}

export function auditChangedFiles(files) {
  const findings = [];
  let expectDelta = 0;

  for (const file of files) {
    const { path, status, oldText = '', newText = '', binary = false } = file;
    if (isExcluded(path) || binary) continue;

    if (status === 'D' && (path.endsWith('.test.ts') || /(^|\/)__tests__(\/|$)/.test(path))) {
      findings.push(`deleted test file: ${path}`);
    }

    if (testFile(path)) {
      expectDelta += occurrences(newText, /\bexpect\s*\(/g) - occurrences(oldText, /\bexpect\s*\(/g);
      if (testFlagPatterns.some((pattern) => occurrences(newText, pattern) > occurrences(oldText, pattern))) {
        findings.push(`new Vitest skip/only/todo/xfail flag: ${path}`);
      }
    }

    for (const pattern of suppressionPatterns) {
      if (occurrences(newText, pattern) > occurrences(oldText, pattern)) {
        findings.push(`new suppression comment (${pattern.source}): ${path}`);
      }
    }
  }

  if (expectDelta < 0) findings.push(`test expect( count decreased by ${-expectDelta}`);
  return { clean: findings.length === 0, findings };
}

function git(args, encoding = 'buffer') {
  return execFileSync('git', args, { encoding, maxBuffer: 32 * 1024 * 1024 });
}

function readBlob(hash) {
  if (/^0+$/.test(hash)) return '';
  const bytes = git(['cat-file', 'blob', hash]);
  if (bytes.includes(0)) return { binary: true, text: '' };
  return bytes.toString('utf8');
}

export function changedFilesFromGit(range) {
  const raw = git(['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', range]);
  const fields = raw.toString('utf8').split('\0');
  if (fields.at(-1) === '') fields.pop();
  const numstat = git(['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', range]).toString('utf8');
  const binaryPaths = new Set(numstat.split('\0').filter((entry) => entry.startsWith('-\t-\t')).map((entry) => entry.slice(4)));
  const files = [];

  for (let index = 0; index < fields.length; index += 2) {
    const header = fields[index];
    const path = fields[index + 1];
    const [, , oldHash, newHash, status] = header.split(' ');
    const oldBlob = readBlob(oldHash);
    const newBlob = readBlob(newHash);
    files.push({
      path,
      status: status[0],
      binary: binaryPaths.has(path) || typeof oldBlob !== 'string' || typeof newBlob !== 'string',
      oldText: typeof oldBlob === 'string' ? oldBlob : '',
      newText: typeof newBlob === 'string' ? newBlob : '',
    });
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const range = process.argv[2] ?? 'origin/main...HEAD';
  const result = auditChangedFiles(changedFilesFromGit(range));
  if (result.clean) {
    console.log('Diff policy audit passed.');
  } else {
    console.error(result.findings.map((finding) => `- ${finding}`).join('\n'));
    process.exitCode = 1;
  }
}
