import fs from 'node:fs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger({ file = process.env.PI_GUI_LOG, level = 'info' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const stream = file ? fs.createWriteStream(file, { flags: 'a' }) : null;

  function emit(lvl, message) {
    if ((LEVELS[lvl] ?? LEVELS.info) < threshold) return;
    const line = '[' + new Date().toISOString() + '] ' + lvl.toUpperCase() + ' ' + message + '\n';
    if (stream) stream.write(line);
    else process.stderr.write(line);
  }

  return {
    debug: (m) => emit('debug', m),
    info: (m) => emit('info', m),
    warn: (m) => emit('warn', m),
    error: (m) => emit('error', m),
    close: () => stream?.end(),
  };
}
