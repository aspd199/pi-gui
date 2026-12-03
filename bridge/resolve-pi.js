import fs from 'node:fs';
import path from 'node:path';
import { BridgeError, ErrorCode } from './errors.js';

const PKG_NAME = '@earendil-works/pi-coding-agent';
const SHIM_EXTS = ['.cmd', '.bat', '.exe'];

export function findShim() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of SHIM_EXTS) {
      const candidate = path.join(dir, `pi${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function readShimEntry(shimPath) {
  // 原生安装只有一个 pi.exe，没有可解析的 .cmd/.bat 包装，直接当入口用
  if (shimPath.toLowerCase().endsWith('.exe')) return shimPath;
  if (!/\.[a-z]+$/i.test(shimPath)) {
    throw new BridgeError(ErrorCode.PI_NOT_FOUND, `不支持的 shim 类型: ${shimPath}`);
  }
  const dir = path.dirname(shimPath);
  const content = fs.readFileSync(shimPath, 'utf8');
  const candidates = [...content.matchAll(/"([^"]+\.js)"/gi)].map((m) => m[1]);
  for (const raw of candidates.reverse()) {
    const expanded = raw
      .replace(/%~dp0/gi, dir + path.sep)
      .replace(/%dp0%/gi, dir + path.sep)
      .replace(/\\/g, path.sep);
    const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(dir, expanded);
    if (fs.existsSync(resolved)) return resolved;
  }
  throw new BridgeError(ErrorCode.PI_NOT_FOUND, `shim 中找不到可用入口: ${shimPath}`);
}

function readPackageRoot(cliEntry) {
  let dir = path.dirname(cliEntry);
  for (let depth = 0; depth < 10; depth += 1) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.name === PKG_NAME) return { root: dir, pkg };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function resolveSdkEntry(root, pkg) {
  const exp = pkg.exports?.['.'];
  const rel = typeof exp === 'string' ? exp : exp?.import || pkg.main || './dist/index.js';
  return path.resolve(root, rel);
}

let cached = null;

export function resolvePi({ refresh = false } = {}) {
  if (cached && !refresh) return cached;
  const shim = findShim();
  if (!shim) {
    throw new BridgeError(
      ErrorCode.PI_NOT_FOUND,
      'PATH 中找不到 pi，请确认已全局安装 pi 且其 bin 目录在 PATH 中',
    );
  }
  const cliEntry = readShimEntry(shim);
  const found = readPackageRoot(cliEntry);
  if (!found) {
    // 原生 exe 安装没有可加载的 SDK，桌面端靠 RpcClient 跑，只能换安装方式
    const hint = cliEntry.toLowerCase().endsWith('.exe')
      ? `。检测到原生安装（${path.basename(cliEntry)}），桌面端需要 npm/pnpm 全局安装的 pi 才能加载 RpcClient`
      : '';
    throw new BridgeError(
      ErrorCode.PI_NOT_FOUND,
      `入口 ${cliEntry} 向上未找到 ${PKG_NAME}${hint}`,
    );
  }
  cached = {
    shim,
    cliEntry,
    packageRoot: found.root,
    version: found.pkg.version,
    sdkEntry: resolveSdkEntry(found.root, found.pkg),
  };
  return cached;
}

export async function loadSdk(piInfo = resolvePi()) {
  const { pathToFileURL } = await import('node:url');
  try {
    return await import(pathToFileURL(piInfo.sdkEntry).href);
  } catch (err) {
    throw new BridgeError(ErrorCode.PI_NOT_FOUND, `加载 SDK 失败: ${err.message}`, { cause: err });
  }
}
