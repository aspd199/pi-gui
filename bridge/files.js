import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.tmp',
]);

const MAX_FILES = 20000;
const CACHE_TTL_MS = 15000;
// 单次遍历的时间预算：宁可结果少一点，也不能把桥接主线程占住
const TIME_BUDGET_MS = 3000;

const cache = new Map();
const pending = new Map();

// 必须异步：同步递归会在搜索期间卡住所有会话的 prompt 与事件处理
async function walk(root) {
  const files = [];
  const stack = [root];
  const deadline = Date.now() + TIME_BUDGET_MS;

  while (stack.length > 0 && files.length < MAX_FILES) {
    if (Date.now() > deadline) break;
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
        stack.push(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        files.push(path.join(dir, entry.name));
      }
      if (files.length >= MAX_FILES) break;
    }
  }
  return files;
}

async function listFiles(root) {
  const hit = cache.get(root);
  const now = Date.now();
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.files;

  // 同一目录的并发搜索共用一次遍历，避免连续输入触发多次全盘扫描
  const running = pending.get(root);
  if (running) return running;

  const job = (async () => {
    let files = [];
    try {
      files = (await walk(root)).map((full) => path.relative(root, full).split(path.sep).join('/'));
    } catch {
      files = [];
    }
    cache.set(root, { at: Date.now(), files });
    return files;
  })();

  pending.set(root, job);
  try {
    return await job;
  } finally {
    pending.delete(root);
  }
}

function score(rel, needle) {
  if (!needle) return 1;
  const lower = rel.toLowerCase();
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  if (base.startsWith(needle)) return 100 - Math.min(20, base.length - needle.length);
  const inBase = base.indexOf(needle);
  if (inBase >= 0) return 70 - Math.min(30, inBase);
  const inPath = lower.indexOf(needle);
  if (inPath >= 0) return 40 - Math.min(20, inPath / 8);
  return 0;
}

/**
 * @param {{ cwd?: string, query?: string, limit?: number }} [options]
 */
export async function searchFiles({ cwd, query = '', limit = 30 } = {}) {
  const root = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
  const needle = String(query ?? '').trim().toLowerCase();
  const ranked = [];
  for (const rel of await listFiles(root)) {
    const value = score(rel, needle);
    if (value <= 0) continue;
    ranked.push({ rel, value });
  }
  ranked.sort((a, b) => b.value - a.value || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel));
  const max = Math.max(1, Math.min(200, Number(limit) || 30));
  return ranked.slice(0, max).map(({ rel }) => ({
    path: rel,
    name: rel.slice(rel.lastIndexOf('/') + 1),
    dir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
  }));
}
