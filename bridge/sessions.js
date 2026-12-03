import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSdk } from './resolve-pi.js';
import { BridgeError, ErrorCode } from './errors.js';

const PREVIEW_LIMIT = 140;
const DEFAULT_LIMIT = 60;

// 会话文件的合法根目录：pi 自己的会话目录 + 显式 --session-dir + 实际列出过的目录
let extraRoots = [];
let userCwd = null;
// pi 的会话目录可能不在 ~/.pi（自定义配置、跨盘安装），以「真的列出过会话的目录」为准
const discoveredRoots = new Set();

export function setSessionRoots(dirs = []) {
  extraRoots = dirs.filter(Boolean).map((dir) => path.resolve(String(dir)));
}

export function setUserCwd(dir) {
  userCwd = dir ? path.resolve(String(dir)) : null;
}

function allowedRoots() {
  return [path.join(os.homedir(), '.pi'), ...extraRoots, ...discoveredRoots];
}

function insideRoot(file, root) {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function previewOf(info) {
  const raw = info.name || info.firstMessage || '';
  const text = String(raw).replace(/\s+/g, ' ').trim();
  if (!text || text === '(no messages)') return '';
  return text.length > PREVIEW_LIMIT ? text.slice(0, PREVIEW_LIMIT) + '…' : text;
}

// pi 返回的 created/modified 是 Date 对象，直接当字符串比较会退化成按星期名排序
function toIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toSummary(info) {
  return {
    id: info.id,
    path: info.path,
    cwd: info.cwd,
    name: info.name ?? null,
    created: toIso(info.created),
    modified: toIso(info.modified),
    messageCount: info.messageCount ?? 0,
    preview: previewOf(info),
  };
}

// 只接受已存在的 .jsonl 会话文件，且必须落在会话目录内，避免误删误改其它路径
function sessionFileOf(target) {
  if (typeof target !== 'string' || !target.trim()) {
    throw new BridgeError(ErrorCode.BAD_STATE, '缺少会话文件路径');
  }
  const file = path.resolve(target);
  if (path.extname(file).toLowerCase() !== '.jsonl') {
    throw new BridgeError(ErrorCode.BAD_STATE, '不是会话文件: ' + file);
  }
  if (!allowedRoots().some((root) => insideRoot(file, root))) {
    throw new BridgeError(ErrorCode.BAD_STATE, '拒绝操作会话目录之外的路径: ' + file);
  }
  if (!fs.existsSync(file)) {
    throw new BridgeError(ErrorCode.BAD_STATE, '会话文件不存在: ' + file);
  }
  return file;
}

// 导出目标由界面给出，只允许落到家目录 / 会话目录 / 当前工作目录之内
export function assertExportPath(target) {
  if (!target) return undefined;
  const file = path.resolve(String(target));
  if (path.extname(file).toLowerCase() !== '.html') {
    throw new BridgeError(ErrorCode.BAD_STATE, '导出文件必须是 .html: ' + file);
  }
  const roots = [os.homedir(), ...allowedRoots(), ...(userCwd ? [userCwd] : [])];
  if (!roots.some((root) => insideRoot(file, root))) {
    throw new BridgeError(ErrorCode.BAD_STATE, '拒绝导出到工作目录之外的路径: ' + file);
  }
  return file;
}

// 改名不改写整个文件，只追加一条 session_info，与 pi 自己的重命名行为一致
/**
 * @param {{ path?: string, name?: string }} [options]
 */
export async function renameSession({ path: target, name } = {}) {
  const file = sessionFileOf(target);
  const clean = String(name ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!clean) throw new BridgeError(ErrorCode.BAD_STATE, '会话名称不能为空');

  const sdk = await loadSdk();
  const { SessionManager } = sdk;
  if (typeof SessionManager?.open !== 'function') {
    throw new BridgeError(ErrorCode.UNKNOWN, 'pi SDK 未提供 SessionManager.open');
  }
  const manager = SessionManager.open(file);
  if (typeof manager.appendSessionInfo !== 'function') {
    throw new BridgeError(ErrorCode.UNKNOWN, 'pi SDK 未提供 appendSessionInfo');
  }
  manager.appendSessionInfo(clean);
  return { name: clean, path: file };
}

/**
 * @param {{ path?: string }} [options]
 */
export async function deleteSession({ path: target } = {}) {
  const file = sessionFileOf(target);
  let lastError;
  // Windows 上 pi 进程刚退出时文件句柄释放有延迟，EPERM/EBUSY 短暂重试
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.unlinkSync(file);
      return { deleted: true, path: file };
    } catch (err) {
      lastError = err;
      if (err.code !== 'EPERM' && err.code !== 'EBUSY') break;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }
  throw new BridgeError(
    ErrorCode.COMMAND_FAILED,
    `删除会话失败: ${lastError?.message ?? '未知错误'}`,
    { cause: lastError },
  );
}

// 会话索引由 pi 的 SessionManager 提供，GUI 不自建存储
/**
 * @param {{ cwd?: string, sessionDir?: string, limit?: number }} [options]
 */
export async function listSessions({ cwd, sessionDir, limit = DEFAULT_LIMIT } = {}) {
  const sdk = await loadSdk();
  const { SessionManager } = sdk;
  if (typeof SessionManager?.list !== 'function' || typeof SessionManager?.listAll !== 'function') {
    throw new BridgeError(ErrorCode.UNKNOWN, 'pi SDK 未提供 SessionManager.list/listAll');
  }

  const sessions = sessionDir
    ? await SessionManager.listAll(sessionDir)
    : cwd
      ? await SessionManager.list(cwd)
      : await SessionManager.listAll();
  // 先归一成 ISO 字符串再排序：ISO 8601 可直接按字典序比较，Date 对象不行
  const summaries = sessions
    .map(toSummary)
    .sort((a, b) => String(b.modified ?? '').localeCompare(String(a.modified ?? '')));

  for (const item of summaries) {
    if (item.path) discoveredRoots.add(path.dirname(item.path));
  }

  if (cwd || sessionDir) {
    const max = Math.max(1, Number(limit) || DEFAULT_LIMIT);
    return summaries.slice(0, max);
  }

  // 不带 cwd 时是全局列表：按项目分组、每组各自限额，否则老项目会被整体截断
  const max = Math.max(1, Number(limit) || DEFAULT_LIMIT);
  const groups = new Map();
  for (const item of summaries) {
    const key = item.cwd ?? '';
    const bucket = groups.get(key);
    if (!bucket) {
      groups.set(key, [item]);
      continue;
    }
    if (bucket.length < max) bucket.push(item);
  }
  return [...groups.values()].flat();
}
