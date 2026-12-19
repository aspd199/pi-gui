import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Method, MUTATING_METHODS } from '../bridge/contract.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

test('contract.js 只含纯常量与类型，不得 import 或 require', () => {
  const text = fs.readFileSync(path.join(root, 'bridge/contract.js'), 'utf8');
  assert.doesNotMatch(text, /^\s*import\s/m);
  assert.doesNotMatch(text, /\brequire\s*\(/);
});

test('UI 调用 request 时不得传方法名字面量', () => {
  const files = walk(path.join(root, 'ui/src'), ['.ts', '.tsx']);
  const offenders = [];
  const pattern = /\.request(?:\s*<[^(]*>)?\s*\(\s*(['"])([a-z_]+)\1/g;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) {
      offenders.push(`${path.relative(root, file)}: ${match[2]}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('protocol.js 的 case 与 Method 一一对应', () => {
  const text = fs.readFileSync(path.join(root, 'bridge/protocol.js'), 'utf8');
  const cases = [...text.matchAll(/case Method\.([A-Z_]+):/g)].map((match) => match[1]);
  const keys = Object.keys(Method);
  const values = Object.values(Method);
  assert.equal(new Set(keys).size, keys.length, 'Method 键重复');
  assert.equal(new Set(values).size, values.length, 'Method 值重复');
  assert.deepEqual([...cases].sort(), [...keys].sort());
});

test('MUTATING_METHODS 必须是 Method 的子集', () => {
  const values = new Set(Object.values(Method));
  assert.ok(MUTATING_METHODS.length > 0);
  for (const name of MUTATING_METHODS) assert.ok(values.has(name), `未知方法: ${name}`);
});

test('非 preview 目录不得引用 preview 模块', () => {
  const previewDir = path.join(root, 'ui/src/preview') + path.sep;
  const files = walk(path.join(root, 'ui/src'), ['.ts', '.tsx']).filter(
    (file) => !file.startsWith(previewDir),
  );
  const offenders = [];
  const pattern = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) {
      const spec = match[1];
      if (/(^|\/)preview(\/|\.|$)/.test(spec)) {
        offenders.push(`${path.relative(root, file)}: ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('正式入口不得出现 preview', () => {
  for (const rel of ['ui/index.html', 'ui/src/main.tsx']) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(text, /preview/i, `${rel} 出现 preview`);
  }
});
