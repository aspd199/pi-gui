import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BridgeError, ErrorCode } from './errors.js';

/**
 * GUI 自身的持久配置，保存于 ~/.pi/gui/config.json，结构与 pi 的 settings / mcp 无关：
 * { log: { enabled: boolean, file: string | null } }
 * file 为空时日志写到 <gui>/logs/gui.log（桥接日志）与 <gui>/logs/shell.log（壳层 trace）。
 */

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function guiDir() {
  return path.join(os.homedir(), '.pi', 'gui');
}

export function guiConfigPath() {
  return path.join(guiDir(), 'config.json');
}

export function logsDir() {
  return path.join(guiDir(), 'logs');
}

export function defaultLogFile() {
  return path.join(logsDir(), 'gui.log');
}

export function shellLogFile() {
  return path.join(logsDir(), 'shell.log');
}

function normalizeLog(raw) {
  if (!isPlainObject(raw)) return { enabled: true, file: null };
  return {
    enabled: raw.enabled !== false,
    file: typeof raw.file === 'string' && raw.file.trim() ? raw.file.trim() : null,
  };
}

/**
 * @returns {{ path: string, exists: boolean, error: string | null, log: { enabled: boolean, file: string | null } }}
 */
export function readGuiConfig() {
  const file = guiConfigPath();
  const result = { path: file, exists: false, error: null, log: { enabled: true, file: null } };
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') result.error = err.message;
    return result;
  }
  result.exists = true;
  try {
    const doc = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!isPlainObject(doc)) {
      result.error = '顶层必须是 JSON 对象';
      return result;
    }
    result.log = normalizeLog(doc.log);
  } catch (err) {
    result.error = `JSON 解析失败：${err.message}`;
  }
  return result;
}

/** 当前生效的桥接日志文件；未启用或配置损坏时返回 null 不落盘 */
export function resolveLogFile() {
  const state = readGuiConfig();
  if (state.error || !state.log.enabled) return null;
  if (!state.log.file) return defaultLogFile();
  return path.isAbsolute(state.log.file) ? state.log.file : path.join(guiDir(), state.log.file);
}

function mergePatch(target, patch) {
  const next = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key];
      continue;
    }
    if (isPlainObject(value) && isPlainObject(next[key])) next[key] = mergePatch(next[key], value);
    else next[key] = value;
  }
  return next;
}

/**
 * 写入 GUI 配置（顶层按键合并）。已有文件损坏时拒绝覆盖，避免抹掉用户手写的其它配置。
 * @param {Record<string, any>} patch
 * @returns {Promise<{ path: string, exists: boolean, error: string | null, log: { enabled: boolean, file: string | null } }>}
 */
export async function writeGuiConfig(patch) {
  if (!isPlainObject(patch)) {
    throw new BridgeError(ErrorCode.BAD_STATE, 'GUI 配置补丁必须是对象');
  }
  const file = guiConfigPath();
  let doc = {};
  try {
    const raw = fs.readFileSync(file, 'utf8');
    try {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (!isPlainObject(parsed)) {
        throw new BridgeError(ErrorCode.BAD_STATE, `GUI 配置顶层必须是 JSON 对象：${file}`);
      }
      doc = parsed;
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError(ErrorCode.BAD_STATE, `GUI 配置无法解析，请先修复 ${file}：${err.message}`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const next = mergePatch(doc, patch);
  const text = `${JSON.stringify(next, null, 2)}\n`;
  await fsp.mkdir(guiDir(), { recursive: true });
  const tmp = path.join(guiDir(), `config.json.${process.pid}.${Date.now()}.tmp`);
  try {
    await fsp.writeFile(tmp, text, 'utf8');
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
  return readGuiConfig();
}
