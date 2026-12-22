import { PiSession, SessionState } from './pi-session.js';
import { resolvePi } from './resolve-pi.js';

export class SessionManager {
  #sessions = new Map();
  #queues = new Map();
  #touched = new Map();
  #opening = new Map();
  // 每个 key 最后一次的会话身份：会话被回收后重建时用，否则 open() 只能按默认值新建空会话
  #identity = new Map();
  #piInfo;
  #defaults;
  #onEventFor;

  constructor(defaults = {}) {
    const { onEventFor, ...rest } = defaults;
    this.#defaults = rest;
    this.#onEventFor = onEventFor ?? null;
  }

  get piInfo() {
    if (!this.#piInfo) this.#piInfo = this.#defaults.piInfo ?? resolvePi();
    return this.#piInfo;
  }

  // 每会话独占一个 pi 进程，切一次留一个会线性叠加：只留最近几个，超出的按最久未用回收
  get maxSessions() {
    return Math.max(1, Number(this.#defaults.maxSessions) || 3);
  }

  async open(key, options = {}) {
    const pending = this.#opening.get(key);
    if (pending) return pending;
    const task = this.#openImpl(key, options);
    this.#opening.set(key, task);
    try {
      return await task;
    } finally {
      if (this.#opening.get(key) === task) this.#opening.delete(key);
    }
  }

  // 新会话的占位 key 与落盘后的 sessionId 是同一个会话：按任一找到就复用，避免同文件起两个 pi 进程
  #findBySessionId(sessionId) {
    if (!sessionId) return null;
    for (const session of this.#sessions.values()) {
      if (session.sessionId === sessionId) return session;
    }
    return null;
  }

  async #openImpl(key, options = {}) {
    const existing = this.#sessions.get(key) ?? this.#findBySessionId(key);
    if (existing) {
      this.#remember(existing.key, options, existing.sessionId);
      this.#touch(existing.key);
      await existing.start();
      return existing;
    }
    const { onEvent, ...overrides } = options;
    // 调用方没给全身份时，用这个 key 上一次的身份补齐，避免退回默认目录新建会话
    const merged = { ...(this.#identity.get(key) ?? {}), ...overrides };
    const session = new PiSession(key, { ...this.#defaults, ...merged, piInfo: this.piInfo });
    // 监听器必须在 start 之前挂上：pi 启动即推 extension_ui_request，自动重建的会话也要能推事件
    const listener = onEvent ?? this.#onEventFor?.(key);
    if (listener) session.on(listener);
    this.#sessions.set(key, session);
    this.#touch(key);
    try {
      await session.start();
    } catch (err) {
      this.#sessions.delete(key);
      this.#touched.delete(key);
      throw err;
    }
    this.#remember(key, merged, session.sessionId);
    await this.#evict(key);
    return session;
  }

  get(key) {
    return this.#sessions.get(key) ?? this.#findBySessionId(key);
  }

  list() {
    return [...this.#sessions.values()].map((s) => ({
      key: s.key,
      state: s.state,
      sessionId: s.sessionId,
    }));
  }

  #touch(key) {
    this.#touched.set(key, Date.now());
  }

  // 只记会话身份相关的字段；模型、思考等级这类每次 prompt 都可变的参数不进这里
  #remember(key, options = {}, sessionId = null) {
    const prev = this.#identity.get(key) ?? {};
    const next = { ...prev };
    for (const field of ['cwd', 'sessionId', 'sessionDir']) {
      if (options[field]) next[field] = options[field];
    }
    if (sessionId) next.sessionId = sessionId;
    if (Object.keys(next).length > 0) this.#identity.set(key, next);
  }

  async #evict(currentKey) {
    while (this.#sessions.size > this.maxSessions) {
      const candidates = [...this.#sessions.entries()]
        .filter(([key, session]) => key !== currentKey && session.state !== SessionState.STREAMING)
        .sort((a, b) => (this.#touched.get(a[0]) ?? 0) - (this.#touched.get(b[0]) ?? 0));
      const victim = candidates[0];
      if (!victim) return;
      try {
        await this.close(victim[0]);
      } catch {
        // 关不掉就留到下一轮，不阻断当前会话
        return;
      }
    }
  }

  // 同一会话的 prompt 串行化，避免两个请求同时写同一个 pi 进程
  enqueue(key, task) {
    key = this.get(key)?.key ?? key;
    const prev = this.#queues.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.#queues.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }

  async prompt(key, message, options = {}) {
    // 会话可能已被回收或桥接重启过（内存里的会话全丢），身份随 prompt 带进来才能接回原文件
    const identity = {};
    for (const field of ['cwd', 'sessionId', 'sessionDir']) {
      if (options[field]) identity[field] = options[field];
    }
    const session = await this.open(key, identity);
    const actualKey = session.key;
    this.#touch(actualKey);
    // steer / followUp 是插队消息，排在上一轮 settled 之后就没意义了
    if (options.behavior === 'steer' || options.behavior === 'followUp') {
      return session.prompt(message, options);
    }
    return this.enqueue(actualKey, () => session.prompt(message, options));
  }

  // 运行中也允许执行（TUI 同样不打断本轮），不能进 prompt 队列
  /**
   * @param {string} key
   * @param {string} command
   * @param {{ cwd?: string, sessionId?: string, sessionDir?: string, excludeFromContext?: boolean, timeoutMs?: number }} [options]
   */
  async bash(key, command, options = {}) {
    const identity = {};
    for (const field of ['cwd', 'sessionId', 'sessionDir']) {
      if (options[field]) identity[field] = options[field];
    }
    const session = await this.open(key, identity);
    this.#touch(session.key);
    return session.bash(command, options);
  }

  async close(key) {
    const session = this.get(key);
    if (!session) return false;
    const actualKey = session.key;
    // fork / clone 之后 sessionId 会变，回收时记下最新的，重建才能接回同一个文件
    this.#remember(actualKey, {}, session.sessionId);
    await session.stop();
    this.#sessions.delete(actualKey);
    this.#queues.delete(actualKey);
    this.#touched.delete(actualKey);
    return true;
  }

  async closeAll() {
    const keys = [...this.#sessions.keys()];
    await Promise.allSettled(keys.map((k) => this.close(k)));
    return keys.length;
  }
}
