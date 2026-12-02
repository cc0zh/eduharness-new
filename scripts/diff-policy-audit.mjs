import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const suppressionPatterns = [
  /eslint-disable\b/i,
  /@ts-ignore\b/i,
  /@ts-expect-error\b/i,
  /@ts-nocheck\b/i,
  /biome-ignore\b/i,
];
const testFlagPatterns = [
  /\b(?:it|test|describe|suite|spec)\s*\.\s*skip(?:If)?\b/i,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*concurrent\s*\.\s*(?:skip|only)\b/i,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*only\b/i,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*todo\b/i,
  /\b(?:it|test|describe|suite|spec)\s*\.\s*(?:xfail|fails)\b/i,
  /\bxit\s*\(/i,
  /\bxdescribe\s*\(/i,
  /\bfit\s*\(/i,
  /\bctx\s*\.\s*skip\s*\(/i,
  /\bt\s*\.\s*skip\s*\(/i,
  /\bxfail\b/i,
  /\.\s*todo\b/i,
];
const codeExtensions = /\.(?:ts|tsx|js|mjs|cjs|mts|cts|jsx)$/i;
const testExtensions = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs|jsx)$/i;

export function isTestFile(path) {
  return testExtensions.test(path) || /(?:^|\/)(?:__tests__|tests)(?:\/|$)/i.test(path);
}

function occurrences(text, pattern) {
  return [...text.matchAll(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g'))].length;
}

function withoutComments(text) {
  let result = '';
  let state = 'code';
  let quote = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (state === 'line') {
      if (char === '\n') { result += char; state = 'code'; }
      else result += ' ';
    } else if (state === 'block') {
      if (char === '*' && next === '/') { result += '  '; index += 1; state = 'code'; }
      else result += char === '\n' ? '\n' : ' ';
    } else if (state === 'string') {
      result += char;
      if (char === '\\') { result += text[++index] ?? ''; }
      else if (char === quote) state = 'code';
    } else if (char === '/' && next === '/') {
      result += '  '; index += 1; state = 'line';
    } else if (char === '/' && next === '*') {
      result += '  '; index += 1; state = 'block';
    } else if (char === '"' || char === "'" || char === '`') {
      result += char; quote = char; state = 'string';
    } else result += char;
  }
  return result;
}

function isExcluded(path) {
  const basename = path.slice(path.lastIndexOf('/') + 1);
  return path.startsWith('.github/workflows/') ||
    path === 'scripts/diff-policy-audit.mjs' ||
    path === 'scripts/diff-policy-audit.selftest.mjs' ||
    /^(?:pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/i.test(basename);
}

export function auditChangedFiles(files) {
  const findings = [];

  for (const file of files) {
    const { path, status, oldText = '', newText = '', addedLines = [], binary = false } = file;
    if (isExcluded(path) || binary) continue;

    if (status === 'D' && isTestFile(path)) findings.push(`deleted test file: ${path}`);

    if (isTestFile(path)) {
      const oldCount = occurrences(withoutComments(oldText), /\bexpect\s*\(/);
      const newCount = occurrences(withoutComments(newText), /\bexpect\s*\(/);
      if (newCount < oldCount) findings.push(`test expect( count decreased by ${oldCount - newCount}: ${path}`);
      const added = addedLines.join('\n');
      if (testFlagPatterns.some((pattern) => pattern.test(added))) {
        findings.push(`new Vitest skip/only/todo/xfail flag: ${path}`);
      }
    }

    if (codeExtensions.test(path)) {
      const added = addedLines.join('\n');
      for (const pattern of suppressionPatterns) {
        if (pattern.test(added)) findings.push(`new suppression comment (${pattern.source}): ${path}`);
      }
    }
  }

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

function addedLinesFromPatch(patch) {
  const addedLines = new Map();
  let path;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      path = undefined;
      inHunk = false;
    } else if (!inHunk && line.startsWith('+++ ')) {
      const headerPath = decodePatchPath(line.slice(4).split('\t', 1)[0]);
      path = headerPath === '/dev/null' ? undefined : headerPath.replace(/^b\//, '');
    } else if (line.startsWith('@@ ')) {
      inHunk = true;
    } else if (path && line.startsWith('+')) {
      if (!addedLines.has(path)) addedLines.set(path, []);
      addedLines.get(path).push(line.slice(1).replace(/\r$/, ''));
    }
  }
  return addedLines;
}

function decodePatchPath(value) {
  if (!value.startsWith('"')) return value;
  let decoded = '';
  for (let index = 1; index < value.length - 1; index += 1) {
    if (value[index] !== '\\') {
      decoded += value[index];
      continue;
    }
    const escaped = value[++index];
    const simple = { t: '\t', n: '\n', r: '\r', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"' };
    if (escaped in simple) decoded += simple[escaped];
    else if (/[0-7]/.test(escaped)) {
      const octal = value.slice(index, index + 3).match(/^[0-7]{1,3}/)[0];
      decoded += String.fromCharCode(Number.parseInt(octal, 8));
      index += octal.length - 1;
    } else decoded += escaped;
  }
  return decoded;
}

export function changedFilesFromGit(range) {
  const raw = git(['diff', '--raw', '--no-abbrev', '-z', '--no-renames', '--no-ext-diff', range]);
  const fields = raw.toString('utf8').split('\0');
  if (fields.at(-1) === '') fields.pop();
  const numstat = git(['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', range]).toString('utf8');
  const binaryPaths = new Set(numstat.split('\0').filter((entry) => entry.startsWith('-\t-\t')).map((entry) => entry.slice(4)));
  const addedLines = addedLinesFromPatch(git(['diff', '--unified=0', '--no-renames', '--no-ext-diff', range]).toString('utf8'));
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
      oldText: typeof oldBlob === 'string' ? oldBlob : '',
      newText: typeof newBlob === 'string' ? newBlob : '',
      addedLines: addedLines.get(path) ?? [],
      binary: binaryPaths.has(path) || typeof oldBlob !== 'string' || typeof newBlob !== 'string',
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
