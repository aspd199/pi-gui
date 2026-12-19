#!/usr/bin/env node
import process from 'node:process';
import { SessionManager } from './session-manager.js';
import { createDispatcher, event, failure } from './protocol.js';
import { BridgeError, ErrorCode } from './errors.js';
import { resolvePi } from './resolve-pi.js';
import { createLogger } from './logger.js';
import { setSessionRoots, setUserCwd } from './sessions.js';
import { checkForUpdate } from './update-check.js';

const logger = createLogger();
logger.info('host 启动 pid=' + process.pid);

let piInfo;
try {
  piInfo = resolvePi();
  logger.info('pi ' + piInfo.version + ' @ ' + piInfo.shim);
} catch (err) {
  logger.error('pi 解析失败: ' + err.message);
  write({ type: 'fatal', error: err.toJSON?.() ?? { code: ErrorCode.PI_NOT_FOUND, message: err.message } });
  process.exit(3);
}

// 参数可能含带空格的路径：优先按 JSON 数组传，退回带引号的 shell 式切分
function parseArgs(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item));
    } catch {
      // 不是合法 JSON，按下面的引号规则处理
    }
  }
  return (
    text.match(/"[^"]*"|'[^']*'|\S+/g)?.map((item) => item.replace(/^["']|["']$/g, '')) ?? []
  );
}

function sessionDirsOf(args) {
  const dirs = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--session-dir' && args[i + 1]) dirs.push(args[i + 1]);
    else if (args[i].startsWith('--session-dir=')) dirs.push(args[i].slice('--session-dir='.length));
  }
  return dirs;
}

const args = parseArgs(process.env.PI_GUI_ARGS);
setSessionRoots(sessionDirsOf(args));
setUserCwd(process.env.PI_GUI_CWD);
const manager = new SessionManager({
  ...(args.length ? { args } : {}),
  piInfo,
  // prompt 触发的自动重建没有经过 open 请求，监听器只能从这里补
  onEventFor: (key) => (ev) => write(event(key, ev)),
});
const dispatch = createDispatcher(manager, {
  onEvent: (env) => write(env),
  piVersion: piInfo.version,
  onGuiConfigChanged: () => logger.reconfigure(),
});

write({ type: 'ready', pid: process.pid, pi: { version: piInfo.version, shim: piInfo.shim } });

// 启动后异步查一次新版本，前端取 update_check 时直接命中缓存；失败静默
void checkForUpdate({ current: piInfo.version }).catch(() => undefined);

let buffer = '';
let closing = false;

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const raw = buffer.slice(0, idx).replace(/\r$/, '');
    buffer = buffer.slice(idx + 1);
    if (raw.trim()) handleLine(raw);
  }
});
process.stdin.on('end', () => shutdown('stdin-end'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) =>
  logger.error('uncaught: ' + (err instanceof Error ? err.stack ?? err.message : String(err))),
);
process.on('unhandledRejection', (err) =>
  logger.error('unhandledRejection: ' + (err instanceof Error ? err.stack ?? err.message : String(err))),
);

function handleLine(raw) {
  let request;
  try {
    request = JSON.parse(raw);
  } catch (err) {
    write(failure(null, new BridgeError(ErrorCode.UNKNOWN, '命令解析失败: ' + err.message)));
    return;
  }
  Promise.resolve()
    .then(() => dispatch(request))
    .then((res) => write(res))
    .catch((err) => {
      logger.error('dispatch 失败: ' + (err instanceof Error ? err.stack ?? err.message : String(err)));
      const key = request?.params?.key;
      const stderr = key ? manager.get(key)?.getStderr() : '';
      if (stderr) logger.error('pi stderr[' + key + ']: ' + stderr.slice(-2000));
      write(failure(request?.id ?? null, err));
    });
}

function write(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch {
    // 上游已断开，写入失败不改变本进程状态
  }
}

async function shutdown(reason) {
  if (closing) return;
  closing = true;
  logger.info('开始关闭: ' + reason);
  const force = setTimeout(() => {
    logger.warn('关闭超时，强制退出');
    process.exit(1);
  }, 10000);
  try {
    for (const item of manager.list()) {
      const stderr = manager.get(item.key)?.getStderr();
      if (stderr) logger.info('pi stderr[' + item.key + ']: ' + stderr.slice(-1000));
    }
    const closed = await manager.closeAll();
    logger.info('已关闭会话数: ' + closed);
  } catch (err) {
    logger.error('关闭失败: ' + err.message);
  }
  clearTimeout(force);
  logger.close();
  process.exit(0);
}
