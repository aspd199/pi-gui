import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// 版本号优先级：--version 显式指定 > git tag > package.json；三处文件始终对齐
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'package.json');
const tauriPath = path.join(root, 'src-tauri', 'tauri.conf.json');
const cargoPath = path.join(root, 'src-tauri', 'Cargo.toml');
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/;

export function readPackageVersion() {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (!pkg.version) throw new Error('package.json 缺少 version');
  return pkg.version;
}

export function versionFromGitTag() {
  try {
    const tag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return tag.replace(/^v/i, '') || null;
  } catch {
    return null;
  }
}

export function resolveVersion(explicit) {
  if (explicit) {
    if (!SEMVER.test(explicit)) throw new Error(`版本号格式不合法: ${explicit}`);
    return explicit;
  }
  return versionFromGitTag() || readPackageVersion();
}

export function applyVersion(version, { log = () => {} } = {}) {
  if (!SEMVER.test(version)) throw new Error(`版本号格式不合法: ${version}`);

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (pkg.version !== version) {
    pkg.version = version;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    log(`package.json → ${version}`);
  }

  const conf = JSON.parse(fs.readFileSync(tauriPath, 'utf8'));
  if (conf.version !== version) {
    conf.version = version;
    fs.writeFileSync(tauriPath, JSON.stringify(conf, null, 2) + '\n');
    log(`tauri.conf.json → ${version}`);
  }

  const cargo = fs.readFileSync(cargoPath, 'utf8');
  const patched = cargo.replace(/^version = "[^"]*"/m, `version = "${version}"`);
  if (patched !== cargo) {
    fs.writeFileSync(cargoPath, patched);
    log(`Cargo.toml → ${version}`);
  }
  return version;
}

function parseCliVersion(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--version' || argv[i] === '-v') return argv[i + 1] || '';
    if (argv[i].startsWith('--version=')) return argv[i].slice('--version='.length);
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const version = applyVersion(resolveVersion(parseCliVersion(process.argv.slice(2))), {
      log: (message) => console.log(message),
    });
    console.log(`版本一致：${version}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
