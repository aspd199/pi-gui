import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const SAMPLE_BYTES = 512;
const MAX_CONCURRENT = 10;
const INDEX_VERSION = 1;
const PERSIST_DELAY_MS = 5000;
const MAX_TRACKED = 2000;

const indexByFile = new Map();
const pendingSave = new Map();

function agentDir() {
  const env = process.env.PI_CODING_AGENT_DIR;
  return env ? path.resolve(expandTilde(env)) : path.join(os.homedir(), '.pi', 'agent');
}

function expandTilde(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function guiDir() {
  return path.join(os.homedir(), '.pi', 'gui');
}

export function sessionsDir() {
  return path.join(agentDir(), 'sessions');
}

export function defaultSessionDirForCwd(cwd) {
  const resolved = path.resolve(cwd);
  const safe = '--' + resolved.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--';
  return path.join(sessionsDir(), safe);
}

function indexPath() {
  return path.join(guiDir(), 'session-index.json');
}

function loadIndex() {
  const key = indexPath();
  if (indexByFile.has(key)) return indexByFile.get(key);
  const index = new Map();
  indexByFile.set(key, index);
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath(), 'utf8'));
    if (raw.version !== INDEX_VERSION || !raw.entries || typeof raw.entries !== 'object') return index;
    for (const [file, entry] of Object.entries(raw.entries)) {
      if (!entry || !entry.fp || !entry.info) continue;
      const info = entry.info;
      if (
        typeof entry.fp.size !== 'number' ||
        typeof entry.fp.mtimeMs !== 'number' ||
        typeof info.id !== 'string' ||
        typeof info.cwd !== 'string' ||
        typeof info.firstMessage !== 'string' ||
        typeof info.messageCount !== 'number'
      ) continue;
      index.set(file, {
        fp: { size: entry.fp.size, mtimeMs: entry.fp.mtimeMs },
        info: {
          path: file,
          id: info.id,
          cwd: info.cwd,
          name: typeof info.name === 'string' ? info.name : null,
          created: info.created,
          modified: info.modified,
          messageCount: info.messageCount,
          firstMessage: info.firstMessage,
        },
        resume: entry.resume && typeof entry.resume.offset === 'number' && typeof entry.resume.check === 'string'
          ? {
              ino: entry.resume.ino,
              offset: entry.resume.offset,
              headerEnd: entry.resume.headerEnd,
              check: entry.resume.check,
              hasFirstMessage: Boolean(entry.resume.hasFirstMessage),
              lastActivityTime: entry.resume.lastActivityTime,
            }
          : undefined,
      });
    }
  } catch {
    // 索引损坏只冷重建，不把错误抛给调用方
  }
  return index;
}

function persistIndex() {
  const key = indexPath();
  const pending = pendingSave.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSave.delete(key);
  try {
    const entries = {};
    for (const [file, entry] of indexByFile.get(key) ?? []) {
      entries[file] = { fp: entry.fp, info: entry.info, resume: entry.resume };
    }
    const indexFile = indexPath();
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    const tmp = indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: INDEX_VERSION, entries }), { mode: 0o600 });
    fs.renameSync(tmp, indexFile);
  } catch {
    // 索引持久化是尽力而为，内存索引始终是权威
  }
}

function queuePersist() {
  const key = indexPath();
  const existing = pendingSave.get(key);
  if (existing) {
    clearTimeout(existing.timer);
  }
  const timer = setTimeout(() => persistIndex(), PERSIST_DELAY_MS);
  timer.unref?.();
  pendingSave.set(key, { timer });
}

export function flushSessionIndex() {
  persistIndex();
}

function fingerprint(stat) {
  return { size: stat.size, mtimeMs: stat.mtimeMs };
}

function sameFingerprint(a, b) {
  return Boolean(a && b && a.size === b.size && a.mtimeMs === b.mtimeMs);
}

function checkOf(head, tail) {
  return createHash('sha1').update(head).update(tail).digest('base64');
}

function keepLast(buffer, limit) {
  return buffer.length <= limit ? buffer : buffer.subarray(buffer.length - limit);
}

function textOf(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join(' ');
}

function parseLine(line) {
  if (!line || !line.trim()) return null;
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function splitLines(buffer) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0x0a) {
      let end = i;
      if (end > start && buffer[end - 1] === 0x0d) end -= 1;
      parts.push({ bytes: buffer.subarray(start, end), consumed: i - start + 1 });
      start = i + 1;
    }
  }
  return { lines: parts, rest: buffer.subarray(start) };
}

function activityTime(entry) {
  const message = entry.message;
  if (!message || typeof message !== 'object') return undefined;
  if (message.role !== 'user' && message.role !== 'assistant') return undefined;
  if (typeof message.timestamp === 'number') return message.timestamp;
  const t = new Date(entry.timestamp).getTime();
  return Number.isNaN(t) ? undefined : t;
}

function foldEntry(totals, entry) {
  if (entry.type === 'session_info') {
    totals.name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null;
  }
  if (entry.type !== 'message') return;
  totals.messageCount += 1;
  const at = activityTime(entry);
  if (typeof at === 'number') totals.lastActivityTime = Math.max(totals.lastActivityTime ?? 0, at);
  if (!totals.firstMessage) {
    const message = entry.message;
    if (message && message.role === 'user') totals.firstMessage = textOf(message);
  }
}

async function readSampleForResume(file, resume) {
  let handle;
  try {
    handle = await fsp.open(file, 'r');
    const tailStart = Math.max(0, resume.offset - SAMPLE_BYTES);
    const head = Buffer.alloc(resume.headerEnd);
    const tail = Buffer.alloc(resume.offset - tailStart);
    const headResult = await handle.read(head, 0, head.length, 0);
    const tailResult = await handle.read(tail, 0, tail.length, tailStart);
    if (headResult.bytesRead !== head.length || tailResult.bytesRead !== tail.length) return null;
    return checkOf(head, tail) === resume.check ? { head, tail } : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function scanFile(file, previous) {
  try {
    const stat = await fsp.stat(file);
    let start = 0;
    let sampleHead = Buffer.alloc(0);
    let sampleTail = Buffer.alloc(0);
    let totals = { name: null, messageCount: 0, firstMessage: '', lastActivityTime: undefined };
    let id = '';
    let cwd = '';
    let created = null;
    let resume = null;

    const growing = previous?.resume && previous.resume.ino === stat.ino && stat.size > previous.fp.size;
    const verified = growing ? await readSampleForResume(file, previous.resume) : null;

    if (verified) {
      const cached = previous.info;
      start = previous.resume.offset;
      sampleHead = verified.head;
      sampleTail = verified.tail;
      id = cached.id;
      cwd = cached.cwd;
      created = cached.created;
      totals = {
        name: cached.name,
        messageCount: cached.messageCount,
        firstMessage: previous.resume.hasFirstMessage ? cached.firstMessage : '',
        lastActivityTime: previous.resume.lastActivityTime,
      };
      resume = { ...previous.resume };
    }

    let offset = start;
    let carried = Buffer.alloc(0);
    let headerEnd = verified ? previous.resume.headerEnd : 0;
    let headerSeen = Boolean(verified);
    let unterminated = false;
    let runningTail = verified ? sampleTail : Buffer.alloc(0);

    const onLine = (bytes, consumed) => {
      offset += consumed;
      const entry = parseLine(bytes.toString('utf8'));
      if (!entry) return;
      if (!headerSeen) {
        if (entry.type !== 'session') return;
        id = typeof entry.id === 'string' ? entry.id : '';
        cwd = typeof entry.cwd === 'string' ? entry.cwd : '';
        created = typeof entry.timestamp === 'string' ? entry.timestamp : null;
        headerEnd = offset;
        headerSeen = true;
        return;
      }
      foldEntry(totals, entry);
    };

    const handle = await fsp.open(file, 'r');
    try {
      const readBuffer = Buffer.allocUnsafe(64 * 1024);
      let position = start;
      while (position < stat.size) {
        const { bytesRead } = await handle.read(readBuffer, 0, readBuffer.length, position);
        if (bytesRead <= 0) break;
        position += bytesRead;
        const piece = Buffer.from(readBuffer.subarray(0, bytesRead));
        runningTail = keepLast(Buffer.concat([runningTail, piece]), SAMPLE_BYTES);
        const combined = carried.length ? Buffer.concat([carried, piece]) : piece;
        const result = splitLines(combined);
        for (const line of result.lines) onLine(line.bytes, line.consumed);
        carried = result.rest;
      }
    } finally {
      await handle.close().catch(() => undefined);
    }

    if (carried.length) {
      const entry = parseLine(carried.toString('utf8'));
      if (entry) {
        if (!headerSeen) {
          if (entry.type === 'session') {
            id = typeof entry.id === 'string' ? entry.id : '';
            cwd = typeof entry.cwd === 'string' ? entry.cwd : '';
            created = typeof entry.timestamp === 'string' ? entry.timestamp : null;
            headerEnd = offset + carried.length;
            headerSeen = true;
          }
        } else {
          foldEntry(totals, entry);
          unterminated = true;
        }
      }
    }

    if (!headerSeen || !id) return null;

    const fullTail = runningTail;
    let fullHead = sampleHead;
    if (!verified) {
      const headBuf = Buffer.alloc(headerEnd);
      const headHandle = await fsp.open(file, 'r');
      try {
        const { bytesRead } = await headHandle.read(headBuf, 0, headBuf.length, 0);
        if (bytesRead !== headBuf.length) return null;
      } finally {
        await headHandle.close().catch(() => undefined);
      }
      fullHead = headBuf;
    }

    const modifiedRaw = totals.lastActivityTime && totals.lastActivityTime > 0
      ? new Date(totals.lastActivityTime).toISOString()
      : created && !Number.isNaN(new Date(created).getTime())
        ? new Date(created).toISOString()
        : new Date(stat.mtimeMs).toISOString();

    return {
      info: {
        path: file,
        id,
        cwd,
        name: totals.name,
        created: created && !Number.isNaN(new Date(created).getTime()) ? new Date(created).toISOString() : new Date(stat.birthtimeMs).toISOString(),
        modified: modifiedRaw,
        messageCount: totals.messageCount,
        firstMessage: totals.firstMessage || '(no messages)',
      },
      resume: !unterminated && stat.ino > 0 && headerEnd > 0
        ? {
            ino: stat.ino,
            offset,
            headerEnd,
            check: checkOf(fullHead, fullTail),
            hasFirstMessage: totals.firstMessage !== '',
            lastActivityTime: totals.lastActivityTime,
          }
        : undefined,
    };
  } catch {
    return null;
  }
}

async function enumerate(dir) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const direct = entries
    .filter((e) => e.isFile() && e.name.endsWith('.jsonl'))
    .map((e) => path.join(dir, e.name));
  const dirs = entries.filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => path.join(dir, e.name));
  const nested = await Promise.all(dirs.map(async (sub) => {
    try {
      return (await fsp.readdir(sub)).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(sub, f));
    } catch {
      return [];
    }
  }));
  return [...direct, ...nested.flat()];
}

async function mapPool(items, worker) {
  const results = new Array(items.length);
  let next = 0;
  const running = new Set();
  while (next < items.length || running.size > 0) {
    while (next < items.length && running.size < MAX_CONCURRENT) {
      const i = next++;
      const task = worker(items[i], i).then((value) => { results[i] = value; }).finally(() => running.delete(task));
      running.add(task);
    }
    if (running.size) await Promise.race(running);
  }
  return results;
}

/**
 * 轻量列会话：指纹未变直接复用索引，只有增长的文件从上次 offset 续读。
 * 输出字段与 SDK buildSessionInfo 对齐，但不计算 allMessagesText。
 * @param {{ dir?: string }} [options]
 */
export async function scanSessions({ dir } = {}) {
  const root = dir ? path.resolve(dir) : sessionsDir();
  const files = await enumerate(root);
  const index = loadIndex();
  const present = new Set(files);
  let changed = false;
  for (const file of [...index.keys()]) {
    if (!present.has(file) || !path.dirname(file).startsWith(root)) {
      index.delete(file);
      changed = true;
    }
  }

  const scanned = await mapPool(files, async (file) => {
    let stat;
    try {
      stat = await fsp.stat(file);
    } catch {
      index.delete(file);
      changed = true;
      return null;
    }
    const cached = index.get(file);
    const fp = fingerprint(stat);
    if (sameFingerprint(cached?.fp, fp)) return cached.info;
    const result = await scanFile(file, cached);
    if (result) {
      index.set(file, { fp, info: result.info, resume: result.resume });
    } else {
      index.delete(file);
    }
    changed = true;
    return result?.info ?? null;
  });

  if (index.size > MAX_TRACKED) {
    for (const file of [...index.keys()].slice(0, index.size - MAX_TRACKED)) index.delete(file);
    changed = true;
  }
  if (changed) queuePersist();

  return scanned.filter(Boolean).sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
}
