import { createReadStream } from 'node:fs';
import fsp from 'node:fs/promises';
import readline from 'node:readline';
import { projectEditedMessage } from './context.js';
import { sessionFileOf } from './sessions.js';

const CHUNK = 64 * 1024;
const DEFAULT_LIMIT = 60;
const ROLES = new Set(['user', 'assistant', 'toolResult', 'bashExecution']);
// 每个组从一条用户提问、助手回复或 bash 命令开始；同轮工具结果挂在组内
const GROUP_STARTS = new Set(['user', 'assistant', 'bashExecution']);
const editCache = new Map();

// 历史页从文件尾部按行读，context_edit 可能落在更早位置，先单独收集再按 targetId 投影
async function readContextEdits(file) {
  const stat = await fsp.stat(file);
  const cached = editCache.get(file);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.edits;
  const edits = new Map();
  const rl = readline.createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of rl) {
      if (!line.includes('"context_edit"')) continue;
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (value?.type === 'context_edit' && typeof value.targetId === 'string') {
        edits.set(value.targetId, value);
      }
    }
  } finally {
    rl.close();
  }
  if (editCache.size >= 32) editCache.clear();
  editCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, edits });
  return edits;
}

function parseLine(bytes) {
  if (!bytes.length) return null;
  try {
    const text = bytes.toString('utf8').replace(/\r$/, '');
    if (!text.trim()) return null;
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

async function linesBefore(file, before, need) {
  const stat = await fsp.stat(file);
  const end = before == null ? stat.size : Math.max(0, Math.min(Number(before) || 0, stat.size));
  if (end === 0) return [];

  const chunks = [];
  let cursor = end;
  let newlines = 0;
  const handle = await fsp.open(file, 'r');
  try {
    while (cursor > 0 && newlines < need * 4) {
      const start = Math.max(0, cursor - CHUNK);
      const buf = Buffer.alloc(cursor - start);
      const { bytesRead } = await handle.read(buf, 0, buf.length, start);
      if (bytesRead <= 0) break;
      chunks.unshift({ start, bytes: buf.subarray(0, bytesRead) });
      for (let i = 0; i < bytesRead; i += 1) if (buf[i] === 0x0a) newlines += 1;
      cursor = start;
    }
  } finally {
    await handle.close().catch(() => undefined);
  }

  const merged = Buffer.concat(chunks.map((chunk) => chunk.bytes));
  const base = chunks[0]?.start ?? 0;
  const lines = [];
  let start = 0;
  for (let i = 0; i < merged.length; i += 1) {
    if (merged[i] !== 0x0a) continue;
    let stop = i;
    if (stop > start && merged[stop - 1] === 0x0d) stop -= 1;
    lines.push({ start: base + start, end: base + i + 1, bytes: merged.subarray(start, stop) });
    start = i + 1;
  }
  if (start < merged.length) {
    lines.push({ start: base + start, end: base + merged.length, bytes: merged.subarray(start) });
  }
  return lines.filter((line) => line.end <= end);
}

/**
 * @param {{ path?: string, before?: number, limit?: number }} [options]
 */
export async function readHistoryPage({ path: target, before, limit = DEFAULT_LIMIT } = {}) {
  const file = sessionFileOf(target);
  const max = Math.max(1, Math.min(Number(limit) || DEFAULT_LIMIT, 500));
  const [lines, edits] = await Promise.all([linesBefore(file, before, max), readContextEdits(file)]);
  const entries = [];
  for (const line of lines) {
    const value = parseLine(line.bytes);
    const message = value?.type === 'message' ? value.message : null;
    if (!message || typeof message !== 'object' || !ROLES.has(message.role)) continue;
    const projected =
      typeof value.id === 'string' ? projectEditedMessage(message, edits.get(value.id)) : message;
    if (!projected) continue;
    entries.push({ start: line.start, message: projected });
  }
  if (entries.length === 0) return { messages: [], before: 0, hasMore: false };

  const groups = [];
  let tail = null;
  for (const entry of entries) {
    if (!tail || GROUP_STARTS.has(entry.message.role)) {
      tail = [entry];
      groups.push(tail);
    } else {
      tail.push(entry);
    }
  }

  let count = 0;
  let first = 0;
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    count += groups[i].length;
    first = i;
    if (count >= max) break;
  }
  const selected = groups.slice(first).flat();
  return {
    messages: selected.map((entry) => entry.message),
    before: selected[0].start,
    hasMore: selected[0].start > 0,
  };
}
