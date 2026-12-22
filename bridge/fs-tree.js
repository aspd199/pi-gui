import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BridgeError, ErrorCode } from './errors.js';

const MAX_ENTRIES = 2000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
});

function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 只读解析：交谈中出现的路径可能是相对路径、绝对路径或其它任意位置，解析失败按不存在处理
async function inspectExisting(root, target) {
  if (typeof root !== 'string' || !root.trim()) return null;
  if (typeof target !== 'string') return null;
  const raw = target.trim();
  if (!raw || raw.length > 512 || raw.includes('\0') || /[\r\n]/.test(raw)) return null;
  const rootPath = path.resolve(root);
  const targetPath = path.resolve(rootPath, raw);
  let realTarget;
  try {
    realTarget = await fsp.realpath(targetPath);
  } catch {
    return null;
  }
  let stat;
  try {
    stat = await fsp.stat(realTarget);
  } catch {
    return null;
  }
  if (!stat.isFile() && !stat.isDirectory()) return null;
  const isDir = stat.isDirectory();
  return {
    path: targetPath,
    realPath: realTarget,
    name: path.basename(targetPath) || targetPath,
    size: stat.size,
    isDir,
    mime: isDir ? null : IMAGE_MIME[path.extname(targetPath).toLowerCase()] ?? null,
  };
}

async function resolveTarget(root, target, { allowRoot = false } = {}) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new BridgeError(ErrorCode.BAD_STATE, '缺少项目根目录');
  }
  if (typeof target !== 'string' || !target.trim()) {
    throw new BridgeError(ErrorCode.BAD_STATE, '缺少目标路径');
  }
  const rootPath = path.resolve(root);
  const targetPath = path.resolve(rootPath, target);
  let realRoot;
  let realTarget;
  try {
    realRoot = await fsp.realpath(rootPath);
  } catch {
    realRoot = rootPath;
  }
  try {
    realTarget = await fsp.realpath(targetPath);
  } catch {
    throw new BridgeError(ErrorCode.BAD_STATE, `路径不存在: ${targetPath}`);
  }
  if (realTarget === path.parse(realTarget).root) {
    throw new BridgeError(ErrorCode.BAD_STATE, '不能操作磁盘根目录');
  }
  if (!allowRoot && realTarget === realRoot) {
    throw new BridgeError(ErrorCode.BAD_STATE, '不能操作项目根目录本身');
  }
  return { targetPath };
}

/**
 * 列出项目根目录内某个目录的直接子项；只读，路径不得越出 root
 * @param {{ root?: string, dir?: string }} [options]
 */
export async function listDirectory({ root, dir } = {}) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new BridgeError(ErrorCode.BAD_STATE, '缺少项目根目录');
  }
  const rootPath = path.resolve(root);
  const targetPath = typeof dir === 'string' && dir.trim() ? path.resolve(dir) : rootPath;
  let realRoot;
  let realTarget;
  try {
    realRoot = await fsp.realpath(rootPath);
  } catch {
    throw new BridgeError(ErrorCode.BAD_STATE, `项目目录不存在: ${rootPath}`);
  }
  try {
    realTarget = await fsp.realpath(targetPath);
  } catch {
    throw new BridgeError(ErrorCode.BAD_STATE, `目录不存在: ${targetPath}`);
  }
  if (!isWithin(realRoot, realTarget)) {
    throw new BridgeError(ErrorCode.BAD_STATE, '只能浏览项目目录内的内容');
  }

  let dirents;
  try {
    dirents = await fsp.readdir(realTarget, { withFileTypes: true });
  } catch (err) {
    throw new BridgeError(ErrorCode.BAD_STATE, `读取目录失败: ${err?.message ?? err}`);
  }

  const entries = [];
  for (const dirent of dirents) {
    if (entries.length >= MAX_ENTRIES) break;
    let isDir = dirent.isDirectory();
    if (dirent.isSymbolicLink()) {
      try {
        isDir = (await fsp.stat(path.join(realTarget, dirent.name))).isDirectory();
      } catch {
        isDir = false;
      }
    }
    entries.push({
      name: dirent.name,
      path: path.join(targetPath, dirent.name),
      isDir,
      hidden: dirent.name.startsWith('.'),
    });
  }
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  });
  return entries;
}

/**
 * 重命名项目目录内的文件或文件夹；目标已存在时拒绝覆盖
 * @param {{ root?: string, path?: string, name?: string }} [options]
 */
export async function renameEntry({ root, path: target, name } = {}) {
  const { targetPath } = await resolveTarget(root, target);
  if (typeof name !== 'string') {
    throw new BridgeError(ErrorCode.BAD_STATE, '名称必须是字符串');
  }
  const nextName = name.trim();
  if (!nextName) {
    throw new BridgeError(ErrorCode.BAD_STATE, '名称不能为空');
  }
  if (
    nextName === '.' ||
    nextName === '..' ||
    nextName.includes('/') ||
    nextName.includes('\\') ||
    nextName.includes('\0')
  ) {
    throw new BridgeError(ErrorCode.BAD_STATE, '名称不能包含路径分隔符');
  }
  if (nextName === path.basename(targetPath)) {
    return { path: targetPath, name: nextName };
  }
  const destPath = path.join(path.dirname(targetPath), nextName);
  try {
    await fsp.lstat(destPath);
    throw new BridgeError(ErrorCode.BAD_STATE, `目标已存在: ${nextName}`);
  } catch (err) {
    if (err instanceof BridgeError) throw err;
    if (err?.code !== 'ENOENT') {
      throw new BridgeError(ErrorCode.BAD_STATE, `无法检查目标路径: ${err?.message ?? err}`);
    }
  }
  try {
    await fsp.rename(targetPath, destPath);
  } catch (err) {
    throw new BridgeError(ErrorCode.BAD_STATE, `重命名失败: ${err?.message ?? err}`);
  }
  return { path: destPath, name: nextName };
}

function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function runProcess(command, args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error('命令执行超时'));
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 4000) stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `退出码 ${code}`).trim()));
    });
  });
}

async function moveToRecycleBin(targetPath, isDir) {
  if (process.platform === 'win32') {
    const script = [
      'try {',
      '  Add-Type -AssemblyName Microsoft.VisualBasic',
      `  [Microsoft.VisualBasic.FileIO.FileSystem]::Delete${isDir ? 'Directory' : 'File'}(${psQuote(targetPath)}, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)`,
      '  exit 0',
      '} catch {',
      '  [Console]::Error.WriteLine($_.Exception.Message)',
      '  exit 1',
      '}',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    await runProcess('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encoded,
    ]);
    return;
  }
  if (process.platform === 'darwin') {
    const escaped = targetPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = `tell application "Finder" to delete POSIX file "${escaped}"`;
    await runProcess('osascript', ['-e', script]);
    return;
  }
  try {
    await runProcess('gio', ['trash', '--', targetPath]);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    try {
      await runProcess('trash-put', ['--', targetPath]);
    } catch (fallback) {
      if (fallback?.code === 'ENOENT') {
        throw new Error('未找到可用的回收站命令（gio 或 trash-put）');
      }
      throw fallback;
    }
  }
}

/**
 * 将项目目录内的文件或文件夹移入系统回收站（文件夹连同内容一起）
 * @param {{ root?: string, path?: string }} [options]
 */
export async function deleteEntry({ root, path: target } = {}) {
  const { targetPath } = await resolveTarget(root, target);
  let isDir;
  try {
    isDir = (await fsp.lstat(targetPath)).isDirectory();
  } catch (err) {
    throw new BridgeError(ErrorCode.BAD_STATE, `读取路径信息失败: ${err?.message ?? err}`);
  }
  try {
    await moveToRecycleBin(targetPath, isDir);
  } catch (err) {
    throw new BridgeError(ErrorCode.BAD_STATE, `移入回收站失败: ${err?.message ?? err}`);
  }
  return { ok: true, path: targetPath };
}

/**
 * 只读检查项目目录内某个路径是否存在以及类型；不存在或越出项目根时返回 null
 * @param {{ root?: string, path?: string }} [options]
 */
export async function inspectEntry({ root, path: target } = {}) {
  const info = await inspectExisting(root, target);
  if (!info) return null;
  return {
    path: info.path,
    name: info.name,
    isDir: info.isDir,
    image: Boolean(info.mime),
  };
}

/**
 * 读取项目目录内的图片文件并返回 data URL；只读，供悬停缩略图使用
 * @param {{ root?: string, path?: string }} [options]
 */
export async function readImage({ root, path: target } = {}) {
  const info = await inspectExisting(root, target);
  if (!info) {
    throw new BridgeError(ErrorCode.BAD_STATE, `文件不存在: ${target ?? ''}`);
  }
  if (info.isDir) {
    throw new BridgeError(ErrorCode.BAD_STATE, '目标是文件夹，不是图片文件');
  }
  if (!info.mime) {
    throw new BridgeError(ErrorCode.BAD_STATE, '不是支持的图片格式');
  }
  if (info.size > MAX_IMAGE_BYTES) {
    throw new BridgeError(ErrorCode.BAD_STATE, '图片过大，无法预览');
  }
  let buffer;
  try {
    buffer = await fsp.readFile(info.realPath);
  } catch (err) {
    throw new BridgeError(ErrorCode.BAD_STATE, `读取图片失败: ${err?.message ?? err}`);
  }
  return `data:${info.mime};base64,${buffer.toString('base64')}`;
}
