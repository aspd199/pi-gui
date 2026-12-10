export const ErrorCode = Object.freeze({
  PI_NOT_FOUND: 'PI_NOT_FOUND',
  PI_START_FAILED: 'PI_START_FAILED',
  COMMAND_FAILED: 'COMMAND_FAILED',
  TIMEOUT: 'TIMEOUT',
  PROCESS_EXITED: 'PROCESS_EXITED',
  BAD_STATE: 'BAD_STATE',
  CONFLICT: 'CONFLICT',
  UNKNOWN: 'UNKNOWN',
});

export class BridgeError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'BridgeError';
    this.code = code;
  }

  toJSON() {
    return { code: this.code, message: this.message };
  }
}

const EXIT_PATTERN = /exited|closed|terminated|ECONNRESET|EPIPE|killed/i;

/**
 * @param {unknown} err
 * @param {string} [fallbackCode]
 * @returns {BridgeError}
 */
export function normalizeError(err, fallbackCode = ErrorCode.UNKNOWN) {
  if (err instanceof BridgeError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (EXIT_PATTERN.test(message)) {
    return new BridgeError(ErrorCode.PROCESS_EXITED, message, { cause: err });
  }
  return new BridgeError(fallbackCode, message, { cause: err });
}

export function withTimeout(promise, ms, label) {
  if (!ms) return promise;
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new BridgeError(ErrorCode.TIMEOUT, `${label} 超时 ${ms}ms`)),
      ms,
    );
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}
