import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { BridgeError, ErrorCode } from './errors.js';
import { guiDir, readGuiConfig, resolveLogFile } from './gui-config.js';
import { resolvePi } from './resolve-pi.js';

const BACKUP_KEEP = 5;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 5_000;
const BACKUPABLE = new Set(['settings.json', 'mcp.json']);
const RESOURCE_LIST_KEYS = new Set(['packages', 'extensions', 'prompts', 'themes']);
const INTERNAL_MODULE_FILES = ['config.js', 'core/settings-schema.js', 'core/settings-defaults.js'];

/** pi 包实例缓存；pi 升级后由 resolvePi 的 refresh 决定是否重新解析 */
let piInternals = null;

function guiRoot() {
  return guiDir();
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
  const toPath = (rel) => path.join(packageRoot, 'dist', rel);
  const internalModules = INTERNAL_MODULE_FILES.map(toPath);
  // 探测失败直接抛错：内部模块缺失时配置页无法工作，不能带着坏路径继续
  for (const file of internalModules) fs.statSync(file);
  const [config, schema, defaults] = await Promise.all([
    import(pathToFileURL(toPath('config.js')).href),
    import(pathToFileURL(toPath('core/settings-schema.js')).href),
    import(pathToFileURL(toPath('core/settings-defaults.js')).href),
  ]);
  piInternals = { config, schema, defaults, packageRoot, version, internalModules };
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
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) info.error = '顶层必须是 JSON 对象';
    else info.doc = parsed;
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

function isToolModifier(entry) {
  return typeof entry === 'string' && (entry.startsWith('+') || entry.startsWith('-'));
}

function markLayerSources(value, prefix, source, sources) {
  for (const [key, item] of Object.entries(value)) {
    const p = prefix ? `${prefix}.${key}` : key;
    sources[p] = source;
    if (isPlainObject(item)) markLayerSources(item, p, source, sources);
  }
}

/** 项目级覆盖：嵌套对象递归合并，资源列表取并集，defaultTools 全为 ± 前缀时追加 */
function mergeLayers(base, over, prefix, sources) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const p = prefix ? `${prefix}.${key}` : key;
    const current = merged[key];
    if (RESOURCE_LIST_KEYS.has(key) && Array.isArray(current) && Array.isArray(value)) {
      const extra = value.filter((item) => !current.includes(item));
      merged[key] = [...current, ...extra];
    } else if (
      key === 'defaultTools' &&
      Array.isArray(current) &&
      Array.isArray(value) &&
      value.every(isToolModifier)
    ) {
      merged[key] = [...current, ...value];
    } else if (isPlainObject(current) && isPlainObject(value)) {
      merged[key] = mergeLayers(current, value, p, sources);
    } else {
      merged[key] = value;
    }
    sources[p] = 'project';
  }
  return merged;
}

/** 两层都没写的键走 pi 默认值；只标默认值里出现的叶子路径与 schema 顶层键 */
function markDefaultSources(value, prefix, sources) {
  for (const [key, item] of Object.entries(value)) {
    const p = prefix ? `${prefix}.${key}` : key;
    if (!(p in sources)) sources[p] = 'default';
    if (isPlainObject(item)) markDefaultSources(item, p, sources);
  }
}

/**
 * 按 pi 的合并规则得到生效设置，并记录每个点路径的来源。
 * @returns {{ effective: Record<string, any>, sources: Record<string, 'project' | 'global' | 'default'> }}
 */
function effectiveSettings(globalDoc, projectDoc, defaults, schemaProps) {
  const base = globalDoc ?? {};
  const over = projectDoc ?? {};
  const sources = {};
  markLayerSources(base, '', 'global', sources);
  const effective = mergeLayers(base, over, '', sources);
  markDefaultSources(defaults, '', sources);
  for (const key of Object.keys(schemaProps)) {
    if (!(key in sources)) sources[key] = 'default';
  }
  return { effective, sources };
}

/** 只下发布局无关的 schema 元数据，TypeBox 对象本身可直接 JSON 序列化 */
function describeSchemaField(node) {
  const out = {};
  if (!isPlainObject(node)) return out;
  if (typeof node.type === 'string') out.type = node.type;
  if (Array.isArray(node.enum)) out.enum = node.enum;
  const consts = Array.isArray(node.anyOf)
    ? node.anyOf.filter((item) => isPlainObject(item) && 'const' in item).map((item) => item.const)
    : [];
  if (consts.length) out.consts = consts;
  if (typeof node.description === 'string') out.description = node.description;
  if ('default' in node) out.default = node.default;
  if (isPlainObject(node.properties)) {
    out.properties = {};
    for (const [key, value] of Object.entries(node.properties)) {
      out.properties[key] = describeSchemaField(value);
    }
  }
  return out;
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

async function backupFile(filePath, name = path.basename(filePath)) {
  if (!fs.existsSync(filePath)) return null;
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

/** @returns {import('./contract.js').ConfigResources} */
function scanResources(agentDir, cwd) {
  const scan = (/** @type {string} */ kind) => ({
    global: scanResourceDir(path.join(agentDir, kind), 'global'),
    project: cwd ? scanResourceDir(path.join(cwd, '.pi', kind), 'project') : null,
  });
  return {
    extensions: scan('extensions'),
    skills: scan('skills'),
    prompts: scan('prompts'),
  };
}

/**
 * @param {{ cwd?: string | null }} [params]
 * @returns {Promise<import('./contract.js').ConfigSnapshot>}
 */
export async function readConfig({ cwd } = {}) {
  const pi = await loadInternals();
  const agentDir = pi.config.getAgentDir();
  const resolvedCwd = cwd ? path.resolve(cwd) : null;
  const gui = readGuiConfig();

  const globalInfo = readFileInfo(pi.config.getSettingsPath());
  const projectInfo = resolvedCwd ? readFileInfo(path.join(resolvedCwd, '.pi', 'settings.json')) : null;

  const globalMcp = readFileInfo(path.join(agentDir, 'mcp.json'));
  const projectMcp = resolvedCwd ? readFileInfo(path.join(resolvedCwd, '.pi', 'mcp.json')) : null;

  const schemaProps = pi.schema.SettingsSchema.properties;
  const schema = {};
  for (const [key, node] of Object.entries(schemaProps)) schema[key] = describeSchemaField(node);
  const defaults = pi.defaults.SETTINGS_DEFAULTS;
  const merged = effectiveSettings(globalInfo.doc, projectInfo?.doc, defaults, schemaProps);

  return {
    agentDir,
    guiDir: guiRoot(),
    cwd: resolvedCwd,
    piVersion: pi.version,
    nodeVersion: process.version,
    internalModules: pi.internalModules,
    logFile: resolveLogFile(),
    guiConfig: {
      path: gui.path,
      exists: gui.exists,
      error: gui.error,
      log: gui.log,
    },
    settings: {
      global: publicInfo(globalInfo),
      project: projectInfo ? publicInfo(projectInfo) : null,
      effective: merged.effective,
      sources: merged.sources,
    },
    // mcp.json 的 headers 可能含明文令牌，只回结构与服务器名，不回原文
    mcp: {
      global: describeMcp(globalMcp),
      project: projectMcp ? describeMcp(projectMcp) : null,
    },
    schema,
    defaults,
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
 * @returns {Promise<import('./contract.js').ConfigWriteResult>}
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

    const backup = BACKUPABLE.has(path.basename(target)) ? await backupFile(target) : null;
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
 * 系统提示文本文件（PREAMBLE.md / 上下文 AGENTS 文件）：读取与带乐观锁的写入。
 * 与 settings.json 共用同一把写锁和备份目录；AGENTS 目标按 pi 的发现规则选取。
 */

// pi 在单个目录内按此顺序取首个存在的文件作为上下文文件
const CONTEXT_FILE_NAMES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD'];

/** 目录里 pi 实际会加载的上下文文件；一个都不存在时指向待创建的 AGENTS.md */
function contextFileTarget(dir) {
  for (const name of CONTEXT_FILE_NAMES) {
    const candidate = path.join(dir, name);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // 候选不存在则检查下一个
    }
  }
  return path.join(dir, 'AGENTS.md');
}

function sameDir(a, b) {
  return path.relative(path.resolve(a), path.resolve(b)) === '';
}

function isAncestorDir(ancestor, dir) {
  const rel = path.relative(path.resolve(ancestor), path.resolve(dir));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** cwd 的各级上级目录，由近到远，含盘符/文件系统根 */
function ancestorDirs(cwd) {
  const resolved = path.resolve(cwd);
  const dirs = [];
  let current = path.dirname(resolved);
  while (current !== resolved) {
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function readAgentsEntry(scope, dir) {
  return { scope, dir, file: readTextInfo(contextFileTarget(dir)) };
}

function readTextInfo(filePath) {
  const info = {
    path: filePath,
    exists: false,
    text: null,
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
  const text = raw.replace(/^\uFEFF/, '');
  info.text = text;
  info.sha256 = hashText(text);
  try {
    info.mtimeMs = fs.statSync(filePath).mtimeMs;
  } catch {
    info.mtimeMs = 0;
  }
  return info;
}

/**
 * @param {{ cwd?: string | null }} [params]
 * @returns {Promise<import('./contract.js').SystemFilesSnapshot>}
 */
export async function readSystemFiles({ cwd } = {}) {
  const pi = await loadInternals();
  const resolvedCwd = cwd ? path.resolve(cwd) : null;
  const agents = [readAgentsEntry('global', pi.config.getAgentDir())];
  if (resolvedCwd) {
    agents.push(readAgentsEntry('project', resolvedCwd));
    for (const dir of ancestorDirs(resolvedCwd)) {
      // 上级目录只在已有上下文文件时列出，不在用户没放过的目录里新建
      const target = contextFileTarget(dir);
      if (fs.existsSync(target)) agents.push(readAgentsEntry('ancestor', dir));
    }
  }
  return {
    preamble: readTextInfo(path.join(guiRoot(), 'PREAMBLE.md')),
    agents,
  };
}

/**
 * 解析要写入的 AGENTS 目标并做目录归属校验。
 * @returns {{ target: string, backupName: string }}
 */
function resolveAgentsTarget(pi, { scope, dir, cwd }) {
  if (typeof dir !== 'string' || !dir) {
    throw new BridgeError(ErrorCode.BAD_STATE, '缺少 AGENTS 所在目录');
  }
  const resolvedDir = path.resolve(dir);
  if (scope === 'global') {
    if (!sameDir(resolvedDir, pi.config.getAgentDir())) {
      throw new BridgeError(ErrorCode.BAD_STATE, '用户级 AGENTS 必须位于 pi 的 agent 目录');
    }
  } else if (scope === 'project') {
    if (!sameDir(resolvedDir, requireCwd(cwd))) {
      throw new BridgeError(ErrorCode.BAD_STATE, '项目级 AGENTS 必须位于当前工作目录');
    }
  } else if (scope === 'ancestor') {
    if (!isAncestorDir(resolvedDir, requireCwd(cwd))) {
      throw new BridgeError(ErrorCode.BAD_STATE, '只能编辑当前工作目录的上级目录');
    }
    const existing = contextFileTarget(resolvedDir);
    if (!fs.existsSync(existing)) {
      throw new BridgeError(ErrorCode.BAD_STATE, `上级目录中没有上下文文件：${resolvedDir}`);
    }
  } else {
    throw new BridgeError(ErrorCode.BAD_STATE, `不支持的 AGENTS 作用域：${String(scope)}`);
  }
  const target = contextFileTarget(resolvedDir);
  const dirKey = hashText(resolvedDir).slice(0, 10);
  return { target, backupName: `agents-${scope}-${dirKey}.md` };
}

/**
 * 写入系统提示文本文件。base 为读取时下发的 sha256，用于乐观锁冲突检测。
 * 失败或冲突检查失败时抛 BridgeError，不改变原文件。
 * @param {{ file: import('./contract.js').SystemFileName, scope?: import('./contract.js').SystemAgentsScope, dir?: string, text: string, base?: string | null, cwd?: string | null }} params
 * @returns {Promise<import('./contract.js').ConfigWriteResult>}
 */
export async function writeSystemFile({ file, scope, dir, text, base, cwd }) {
  if (typeof text !== 'string') {
    throw new BridgeError(ErrorCode.BAD_STATE, '文件内容必须是字符串');
  }
  const pi = await loadInternals();
  let target;
  let backupName;
  if (file === 'preamble') {
    target = path.join(guiRoot(), 'PREAMBLE.md');
    backupName = 'preamble.md';
  } else if (file === 'agents') {
    ({ target, backupName } = resolveAgentsTarget(pi, { scope, dir, cwd }));
  } else {
    throw new BridgeError(ErrorCode.BAD_STATE, `不支持的系统文件：${String(file)}`);
  }
  return withLock(async () => {
    const current = readTextInfo(target);
    if (current.error) {
      throw new BridgeError(ErrorCode.BAD_STATE, `${path.basename(target)} 无法读取：${current.error}`);
    }
    const expected = base === undefined ? current.sha256 : base;
    if ((expected ?? null) !== (current.sha256 ?? null)) {
      throw new BridgeError(
        ErrorCode.CONFLICT,
        `${path.basename(target)} 已被其他程序修改，请重新加载后再保存`,
      );
    }
    const backup = await backupFile(target, backupName);
    await atomicWrite(target, text, originalMode(target));
    const verify = readTextInfo(target);
    if (verify.error || verify.sha256 !== hashText(text)) {
      if (backup) await fsp.copyFile(backup, target);
      throw new BridgeError(
        ErrorCode.BAD_STATE,
        `写入后校验失败，已回滚：${verify.error ?? '内容不一致'}`,
      );
    }
    return { ok: true, path: target, sha256: verify.sha256, backup };
  });
}

/**
 * @param {{ target?: import('./contract.js').ConfigRevealTarget, cwd?: string | null }} [params]
 */
export async function revealConfig({ target = 'agent', cwd } = {}) {
  const pi = await loadInternals();
  let dir;
  if (target === 'agent') dir = pi.config.getAgentDir();
  else if (target === 'project') dir = path.join(requireCwd(cwd), '.pi');
  else if (target === 'gui') dir = guiRoot();
  else throw new BridgeError(ErrorCode.BAD_STATE, `不支持的打开目标：${String(target)}`);
  await fsp.mkdir(dir, { recursive: true });
  const command =
    process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(command, [dir], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, path: dir };
}
