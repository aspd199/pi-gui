import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { BridgeError, ErrorCode } from './errors.js';
import { resolvePi } from './resolve-pi.js';

const BACKUP_KEEP = 5;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 5_000;
const BACKUPABLE = new Set(['settings.json', 'mcp.json']);
const RESOURCE_LIST_KEYS = new Set(['packages', 'extensions', 'prompts', 'themes']);

/** pi 包实例缓存；pi 升级后由 resolvePi 的 refresh 决定是否重新解析 */
let piInternals = null;

function guiRoot() {
  return path.join(os.homedir(), '.pi', 'gui');
}

function tmpDir() {
  return path.join(guiRoot(), 'tmp');
}

function backupDir() {
  return path.join(guiRoot(), 'backups');
}

function lockPath() {
  return path.join(guiRoot(), 'config.lock');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 加载 pi 包内的配置模块。
 * dist/config.js 与 core/settings-* 不在 package exports 白名单内，只能用 file URL
 * 绕开包解析器；路径取自 resolvePi()，跟着 pnpm 的实际安装位置走，不写死目录。
 */
async function loadInternals() {
  if (piInternals) return piInternals;
  const { packageRoot, version } = resolvePi();
  const toUrl = (rel) => pathToFileURL(path.join(packageRoot, 'dist', rel)).href;
  const [config, schema, defaults] = await Promise.all([
    import(toUrl('config.js')),
    import(toUrl('core/settings-schema.js')),
    import(toUrl('core/settings-defaults.js')),
  ]);
  piInternals = { config, schema, defaults, packageRoot, version };
  return piInternals;
}

/** pi 升级后丢弃缓存的模块实例 */
export function invalidateConfigCache() {
  piInternals = null;
}

function detectIndent(raw) {
  const match = raw.match(/\n([ \t]+)"/);
  if (!match) return '  ';
  return match[1].includes('\t') ? '\t' : ' '.repeat(match[1].length);
}

function hashText(text) {
  return createHash('sha256').update(text).digest('hex');
}

function readFileInfo(filePath) {
  const info = {
    path: filePath,
    exists: false,
    text: null,
    doc: null,
    indentation: '  ',
    sha256: null,
    size: 0,
    mtimeMs: 0,
    error: null,
  };
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') info.error = err.message;
    return info;
  }
  info.exists = true;
  info.size = Buffer.byteLength(raw);
  info.sha256 = hashText(raw);
  info.indentation = detectIndent(raw);
  try {
    info.mtimeMs = fs.statSync(filePath).mtimeMs;
  } catch {
    info.mtimeMs = 0;
  }
  const text = raw.replace(/^\uFEFF/, '');
  info.text = text;
  try {
    info.doc = JSON.parse(text);
  } catch (err) {
    info.error = `JSON 解析失败：${err.message}`;
  }
  return info;
}

function serialize(doc, indentation, trailingNewline) {
  const text = JSON.stringify(doc, null, indentation);
  return trailingNewline ? `${text}\n` : text;
}

/** 按 key 深度合并；值为 null 表示删除该键（回到 pi 默认值） */
function mergePatch(target, patch) {
  const next = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key];
      continue;
    }
    if (isPlainObject(value) && isPlainObject(next[key])) {
      next[key] = mergePatch(next[key], value);
    } else {
      next[key] = value;
    }
  }
  return next;
}

/** 项目级标量覆盖全局，资源列表取并集，与 pi 的合并规则一致 */
function effectiveSettings(globalDoc, projectDoc) {
  const merged = { ...(globalDoc ?? {}) };
  for (const [key, value] of Object.entries(projectDoc ?? {})) {
    const current = merged[key];
    if (RESOURCE_LIST_KEYS.has(key) && Array.isArray(value) && Array.isArray(current)) {
      const extra = value.filter((item) => !current.includes(item));
      merged[key] = [...current, ...extra];
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function publicInfo(info) {
  return {
    path: info.path,
    exists: info.exists,
    sha256: info.sha256,
    size: info.size,
    mtimeMs: info.mtimeMs,
    indentation: info.indentation,
    error: info.error,
    text: info.text,
    doc: info.doc,
  };
}

function requireCwd(cwd) {
  if (!cwd) throw new BridgeError(ErrorCode.BAD_STATE, '项目级配置需要工作目录');
  return path.resolve(cwd);
}

function targetPath(pi, { file, scope, cwd }) {
  if (file === 'settings') {
    return scope === 'project'
      ? path.join(requireCwd(cwd), '.pi', 'settings.json')
      : pi.config.getSettingsPath();
  }
  if (file === 'mcp') {
    return scope === 'project'
      ? path.join(requireCwd(cwd), '.pi', 'mcp.json')
      : path.join(pi.config.getAgentDir(), 'mcp.json');
  }
  throw new BridgeError(ErrorCode.BAD_STATE, `不支持的配置文件：${file}`);
}

async function lockIsStale(file) {
  try {
    const [pid, stamp] = (await fsp.readFile(file, 'utf8')).split(' ');
    if (Date.now() - Number(stamp) > LOCK_STALE_MS) return true;
    process.kill(Number(pid), 0);
    return false;
  } catch (err) {
    return err.code === 'ESRCH' || err.code === 'ENOENT';
  }
}

async function withLock(fn) {
  await fsp.mkdir(guiRoot(), { recursive: true });
  const file = lockPath();
  const started = Date.now();
  for (;;) {
    try {
      const handle = await fsp.open(file, 'wx');
      await handle.writeFile(`${process.pid} ${Date.now()}`);
      await handle.close();
      try {
        return await fn();
      } finally {
        await fsp.rm(file, { force: true });
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (await lockIsStale(file)) {
        await fsp.rm(file, { force: true });
        continue;
      }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new BridgeError(ErrorCode.UNKNOWN, '配置写入锁被占用，请稍后重试');
      }
      await sleep(50);
    }
  }
}

async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      // 跨卷时 rename 不可用，退回复制后替换：放弃原子性，但不丢内容
      if (err.code === 'EXDEV') {
        await fsp.copyFile(from, to);
        await fsp.rm(from, { force: true });
        return;
      }
      if ((err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 2) {
        await sleep(120);
        continue;
      }
      throw err;
    }
  }
}

/** 临时文件写在 gui/tmp，agent 目录只落最终文件 */
async function atomicWrite(target, text, mode) {
  await fsp.mkdir(tmpDir(), { recursive: true });
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const tmp = path.join(tmpDir(), `${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  const handle = await fsp.open(tmp, 'wx', mode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await renameWithRetry(tmp, target);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

async function pruneBackups(name) {
  const entries = (await fsp.readdir(backupDir()))
    .filter((file) => file.startsWith(`${name}.`) && file.endsWith('.bak'))
    .sort();
  const extra = entries.slice(0, Math.max(0, entries.length - BACKUP_KEEP));
  await Promise.all(extra.map((file) => fsp.rm(path.join(backupDir(), file), { force: true })));
}

async function backupFile(filePath) {
  const name = path.basename(filePath);
  if (!BACKUPABLE.has(name) || !fs.existsSync(filePath)) return null;
  await fsp.mkdir(backupDir(), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(backupDir(), `${name}.${stamp}.bak`);
  await fsp.copyFile(filePath, target);
  await pruneBackups(name);
  return target;
}

function originalMode(filePath) {
  try {
    return fs.statSync(filePath).mode & 0o777;
  } catch {
    return 0o600;
  }
}

const RESOURCE_KINDS = ['extensions', 'skills', 'prompts'];

/**
 * 扫描资源目录。settings.json 的 packages 只覆盖"声明的包"，
 * agent/extensions 下直接放的文件不写进 settings，必须单独列出，否则界面上看不见。
 */
function scanResourceDir(dir, scope) {
  const info = { path: dir, scope, exists: false, error: null, items: [] };
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT') info.error = err.message;
    return info;
  }
  info.exists = true;
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    let stat = null;
    try {
      stat = fs.statSync(full);
    } catch {
      stat = null;
    }
    info.items.push({
      name: entry.name,
      kind: entry.isDirectory() ? 'dir' : 'file',
      path: full,
      size: stat?.size ?? 0,
      mtimeMs: stat?.mtimeMs ?? 0,
    });
  }
  info.items.sort((a, b) => a.name.localeCompare(b.name));
  return info;
}

function scanResources(agentDir, cwd) {
  const resources = {};
  for (const kind of RESOURCE_KINDS) {
    resources[kind] = {
      global: scanResourceDir(path.join(agentDir, kind), 'global'),
      project: cwd ? scanResourceDir(path.join(cwd, '.pi', kind), 'project') : null,
    };
  }
  return resources;
}

/**
 * @param {{ cwd?: string | null }} [params]
 */
export async function readConfig({ cwd } = {}) {
  const pi = await loadInternals();
  const agentDir = pi.config.getAgentDir();
  const resolvedCwd = cwd ? path.resolve(cwd) : null;

  const globalInfo = readFileInfo(pi.config.getSettingsPath());
  const projectInfo = resolvedCwd ? readFileInfo(path.join(resolvedCwd, '.pi', 'settings.json')) : null;

  const globalMcp = readFileInfo(path.join(agentDir, 'mcp.json'));
  const projectMcp = resolvedCwd ? readFileInfo(path.join(resolvedCwd, '.pi', 'mcp.json')) : null;

  return {
    agentDir,
    guiDir: guiRoot(),
    cwd: resolvedCwd,
    piVersion: pi.version,
    settings: {
      global: publicInfo(globalInfo),
      project: projectInfo ? publicInfo(projectInfo) : null,
      effective: effectiveSettings(globalInfo.doc, projectInfo?.doc),
    },
    // mcp.json 的 headers 可能含明文令牌，只回结构与服务器名，不回原文
    mcp: {
      global: describeMcp(globalMcp),
      project: projectMcp ? describeMcp(projectMcp) : null,
    },
    schemaKeys: Object.keys(pi.schema.SettingsSchema?.properties ?? {}),
    defaults: pi.defaults.SETTINGS_DEFAULTS ?? {},
    resources: scanResources(agentDir, resolvedCwd),
  };
}

function describeMcp(info) {
  const servers = info.doc?.mcpServers;
  return {
    path: info.path,
    exists: info.exists,
    sha256: info.sha256,
    error: info.error,
    servers: servers && typeof servers === 'object' ? Object.keys(servers) : [],
  };
}

/**
 * 写入配置。base 为读取时下发的 sha256，用于乐观锁冲突检测；
 * patch 走按键合并，doc 走整对象替换。
 */
export async function writeConfig({ scope = 'global', file = 'settings', cwd, patch, doc, base }) {
  const pi = await loadInternals();
  const target = targetPath(pi, { file, scope, cwd });
  if (!patch && !doc) {
    throw new BridgeError(ErrorCode.BAD_STATE, '缺少 patch 或 doc');
  }

  return withLock(async () => {
    const current = readFileInfo(target);
    const expected = base === undefined ? current.sha256 : base;
    if ((expected ?? null) !== (current.sha256 ?? null)) {
      throw new BridgeError(
        ErrorCode.CONFLICT,
        `${path.basename(target)} 已被其他程序修改，请重新加载后再保存`,
      );
    }
    if (current.exists && current.error) {
      throw new BridgeError(
        ErrorCode.BAD_STATE,
        `${path.basename(target)} 当前无法解析，请先修复该文件：${current.error}`,
      );
    }

    const next = doc ?? mergePatch(current.doc ?? {}, patch);
    const trailingNewline = current.exists ? /\n$/.test(current.text ?? '') : true;
    const text = serialize(next, current.indentation, trailingNewline);

    const backup = await backupFile(target);
    await atomicWrite(target, text, originalMode(target));

    const verify = readFileInfo(target);
    if (verify.error) {
      if (backup) await fsp.copyFile(backup, target);
      throw new BridgeError(ErrorCode.BAD_STATE, `写入后校验失败，已回滚：${verify.error}`);
    }

    return { ok: true, path: target, sha256: verify.sha256, backup };
  });
}

/**
 * @param {{ target?: 'agent' | 'project', cwd?: string | null }} [params]
 */
export async function revealConfig({ target = 'agent', cwd } = {}) {
  const pi = await loadInternals();
  const dir = target === 'project' ? path.join(requireCwd(cwd), '.pi') : pi.config.getAgentDir();
  await fsp.mkdir(dir, { recursive: true });
  const command =
    process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(command, [dir], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, path: dir };
}
