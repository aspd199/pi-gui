import fs from 'node:fs';
import path from 'node:path';
import { resolveLogFile } from './gui-config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * @param {{ file?: string | null, level?: string }} [options]
 */
export function createLogger({ file, level = 'info' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  let stream = null;

  function closeStream() {
    const current = stream;
    stream = null;
    current?.end();
  }

  function open(target) {
    closeStream();
    if (!target) return;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const next = fs.createWriteStream(target, { flags: 'a' });
      next.on('error', () => {
        if (stream === next) stream = null;
      });
      stream = next;
    } catch {
      stream = null;
    }
  }

  function emit(lvl, message) {
    if ((LEVELS[lvl] ?? LEVELS.info) < threshold) return;
    const line = '[' + new Date().toISOString() + '] ' + lvl.toUpperCase() + ' ' + message + '\n';
    if (stream) stream.write(line);
    else process.stderr.write(line);
  }

  // 显式传入 file 优先（测试 / 独立脚本）；否则按 GUI 配置决定是否落盘
  open(file !== undefined ? file : resolveLogFile());

  return {
    debug: (m) => emit('debug', m),
    info: (m) => emit('info', m),
    warn: (m) => emit('warn', m),
    error: (m) => emit('error', m),
    reconfigure: () => open(resolveLogFile()),
    close: closeStream,
  };
}
