import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { applyVersion, resolveVersion, versionFromGitTag, root } from './sync-version.mjs';

// 用法：pnpm build [-- --version 0.2.0] [其他 tauri build 参数]
const argv = process.argv.slice(2);
const passthrough = [];
let explicitVersion = null;

for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--version' || arg === '-v') {
    explicitVersion = argv[i + 1] ?? '';
    i += 1;
  } else if (arg.startsWith('--version=')) {
    explicitVersion = arg.slice('--version='.length);
  } else {
    passthrough.push(arg);
  }
}

let version;
try {
  version = applyVersion(resolveVersion(explicitVersion), { log: (m) => console.log(m) });
} catch (err) {
  console.error(`版本处理失败：${err.message}`);
  process.exit(1);
}

const tag = explicitVersion ? null : versionFromGitTag();
const source = explicitVersion ? '命令行指定' : tag === version ? `git tag ${tag}` : 'package.json';
console.log(`构建版本：${version}（来源：${source}）`);

function findCargoDir() {
  const candidates = [];
  if (process.env.CARGO_HOME) candidates.push(path.join(process.env.CARGO_HOME, 'bin'));
  candidates.push(path.join(os.homedir(), '.cargo', 'bin'));
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'cargo.exe')) || fs.existsSync(path.join(dir, 'cargo'))) || null;
}

// tauri CLI 按命令名调用 cargo；GUI 环境有时拿不到 rustup 的 bin，这里补一次
function childEnv() {
  const env = { ...process.env };
  const parts = (env.PATH || '').split(path.delimiter).filter(Boolean);
  const hasCargo = parts.some(
    (dir) => fs.existsSync(path.join(dir, 'cargo.exe')) || fs.existsSync(path.join(dir, 'cargo')),
  );
  if (hasCargo) return env;
  const dir = findCargoDir();
  if (!dir) return env;
  console.log(`PATH 缺少 cargo，已补充：${dir}`);
  env.PATH = [...parts, dir].join(path.delimiter);
  return env;
}

const tauriCli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const result = spawnSync(process.execPath, [tauriCli, 'build', ...passthrough], {
  cwd: root,
  stdio: 'inherit',
  env: childEnv(),
});

if (result.error) {
  console.error(`无法启动 tauri build：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
