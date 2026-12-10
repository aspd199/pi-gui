import process from 'node:process';

// 与 TUI 同一个 endpoint、同样尊重离线开关；UA 按需求改为 Chrome 形态
const LATEST_VERSION_URL = 'https://pi.dev/api/latest-version';
const TIMEOUT_MS = 10000;
const TTL_MS = 6 * 60 * 60 * 1000;

// 固定主版本号，不跟随真实 Chrome 发版
const CHROME_VERSION = '131.0.0.0';

function chromeUserAgent() {
  const platform =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** @type {{ current: string, latest: string | null, newer: boolean, checkedAt: number, error: string | null } | null} */
let cached = null;
/** @type {Promise<any> | null} */
let inflight = null;

function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER.exec(value.trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ?? '' };
}

// 与 pi 的 isNewerPackageVersion 一致：能解析就按 semver 比，解析不了退化为字符串不等。
// 预发布标识按字典序比较，pi 的正式发布不涉及这条分支。
export function isNewerVersion(candidate, current) {
  const left = parseSemver(candidate);
  const right = parseSemver(current);
  if (!left || !right) return String(candidate ?? '').trim() !== String(current ?? '').trim();
  if (left.major !== right.major) return left.major > right.major;
  if (left.minor !== right.minor) return left.minor > right.minor;
  if (left.patch !== right.patch) return left.patch > right.patch;
  if (left.pre === right.pre) return false;
  if (!left.pre) return true;
  if (!right.pre) return false;
  return left.pre > right.pre;
}

function checkDisabled() {
  return Boolean(process.env.PI_OFFLINE) || Boolean(process.env.PI_SKIP_VERSION_CHECK);
}

async function fetchLatest() {
  const res = await fetch(LATEST_VERSION_URL, {
    headers: {
      'User-Agent': chromeUserAgent(),
      accept: 'application/json',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = /** @type {any} */ (await res.json());
  // 实际响应：{ ok: true, version: '1.8.0', packageName: '...' }，无 note 字段；ok 为假视为查询失败
  if (data && data.ok === false) throw new Error(data.error ? String(data.error) : '接口返回 ok=false');
  if (!data || typeof data.version !== 'string' || !data.version.trim()) throw new Error('响应缺少 version');
  return data.version.trim();
}

function snapshot(current, latest, error) {
  return {
    current,
    latest,
    newer: Boolean(latest) && isNewerVersion(latest, current),
    checkedAt: Date.now(),
    error,
  };
}

/**
 * @param {{ current?: string, force?: boolean }} [options]
 */
export async function checkForUpdate({ current, force = false } = {}) {
  const base = String(current ?? '').trim();
  if (!base) return snapshot('', null, '未知当前 pi 版本');
  if (!force && cached && cached.current === base && Date.now() - cached.checkedAt < TTL_MS) return cached;
  if (inflight) return inflight;
  if (checkDisabled()) return snapshot(base, null, '版本检查已关闭');

  inflight = (async () => {
    try {
      const latest = await fetchLatest();
      cached = snapshot(base, latest, null);
    } catch (err) {
      cached = snapshot(base, null, err instanceof Error ? err.message : String(err));
    }
    return cached;
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}
