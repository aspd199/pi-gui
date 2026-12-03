import { BridgeError, ErrorCode, normalizeError, withTimeout } from './errors.js';
import { loadSdk, resolvePi } from './resolve-pi.js';

export const SessionState = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  READY: 'ready',
  STREAMING: 'streaming',
  STOPPED: 'stopped',
  ERROR: 'error',
});

// 会话目录必须显式下发给 pi，否则写入路径与索引路径分叉
function resolveArgs(options) {
  if (Array.isArray(options.args) && options.args.length > 0) return options.args;
  const args = [];
  if (options.sessionDir) args.push('--session-dir', String(options.sessionDir));
  if (options.sessionId) args.push('--session', String(options.sessionId));
  return args;
}

// 只有这四类需要客户端回应，其余 notify / setStatus / setWidget 是单向通知
export const DIALOG_METHODS = new Set(['select', 'confirm', 'input', 'editor']);

export function mapEvent(raw) {
  switch (raw.type) {
    case 'agent_start':
      return { kind: 'run_start', raw };
    case 'agent_end':
      // agent_end 带当轮全部消息（含 system preamble），只保留终止语义，避免大帧挤占 journal 与 IPC
      return {
        kind: 'run_end',
        willRetry: Boolean(raw.willRetry),
        raw: { type: raw.type, willRetry: Boolean(raw.willRetry) },
      };
    case 'agent_settled':
      return {
        kind: 'settled',
        aborted: Boolean(raw.aborted),
        raw: { type: raw.type, aborted: Boolean(raw.aborted) },
      };
    case 'message_start':
      return { kind: 'message_start', role: raw.message?.role, raw };
    case 'message_end':
      return { kind: 'message_end', role: raw.message?.role, message: raw.message, raw };
    case 'message_update': {
      const inner = raw.assistantMessageEvent;
      if (inner?.type === 'text_delta') return { kind: 'text', delta: inner.delta, raw };
      if (inner?.type === 'thinking_delta') return { kind: 'thinking', delta: inner.delta, raw };
      return null;
    }
    case 'tool_execution_start':
      return { kind: 'tool_start', tool: raw.toolName, callId: raw.toolCallId, raw };
    case 'tool_execution_update':
      return { kind: 'tool_update', tool: raw.toolName, callId: raw.toolCallId, raw };
    case 'tool_execution_end':
      return { kind: 'tool_end', tool: raw.toolName, callId: raw.toolCallId, raw };
    case 'extension_ui_request':
      return { kind: 'ui', method: raw.method, payload: raw, raw };
    default:
      return null;
  }
}

function toModelInfo(model) {
  if (!model) return null;
  const input = Array.isArray(model.input) ? model.input : [];
  return {
    id: model.id,
    name: model.name || model.id,
    provider: model.provider,
    images: input.includes('image'),
    reasoning: Boolean(model.reasoning),
  };
}

export class PiSession {
  #key;
  #options;
  #client = null;
  #unsubscribe = null;
  /** @type {string} */
  #state = SessionState.IDLE;
  #listeners = new Set();
  #uiState = new Map();
  #pendingUi = new Map();
  #settleWaiters = [];
  #sessionId = null;
  #sessionFile = null;
  // 最近一次确认可用的会话 id：子进程退出后重建靠它接回原会话，否则会静默新建空会话
  #resumeId = null;
  #watchdog = null;
  #stdinChain = Promise.resolve();

  constructor(key, options = {}) {
    this.#key = key;
    this.#options = options;
  }

  get key() {
    return this.#key;
  }

  get state() {
    return this.#state;
  }

  get sessionId() {
    return this.#sessionId;
  }

  get sessionFile() {
    return this.#sessionFile;
  }

  get uiState() {
    return Object.fromEntries(this.#uiState);
  }

  get pendingUi() {
    return [...this.#pendingUi.values()];
  }

  on(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start() {
    if (this.#state === SessionState.READY || this.#state === SessionState.STREAMING) return this;
    this.#setState(SessionState.STARTING);
    try {
      const client = await this.#ensureClient();
      await withTimeout(client.start(), this.#options.startTimeoutMs ?? 20000, 'pi 启动');
      const state = await client.getState();
      this.#sessionId = state?.sessionId ?? null;
      this.#sessionFile = state?.sessionFile ?? null;
      if (this.#sessionId) this.#resumeId = this.#sessionId;
      this.#setState(SessionState.READY);
      this.#emit({ kind: 'ready', sessionId: this.#sessionId });
      return this;
    } catch (err) {
      const error = normalizeError(err, ErrorCode.PI_START_FAILED);
      // 恢复点指向的会话文件可能已被删除：清掉它按新会话再试，否则这条会话永久停在 ERROR
      if (this.#resumeId && /No session found/i.test(error.message)) {
        this.#resumeId = null;
        this.#client = null;
        this.#stopWatchdog();
        if (this.#unsubscribe) {
          this.#unsubscribe();
          this.#unsubscribe = null;
        }
        this.#setState(SessionState.IDLE);
        return this.start();
      }
      this.#setState(SessionState.ERROR);
      throw error;
    }
  }

  /**
   * @param {string} message
   * @param {{ images?: unknown[], behavior?: string, timeoutMs?: number }} [options]
   */
  async prompt(message, { images, behavior, timeoutMs } = {}) {
    if (this.#state === SessionState.STOPPED) {
      throw new BridgeError(ErrorCode.BAD_STATE, `会话 ${this.#key} 已关闭`);
    }
    if (this.#state === SessionState.IDLE || this.#state === SessionState.ERROR) {
      await this.start();
    }
    const streaming = this.#state === SessionState.STREAMING;
    if (streaming && behavior !== 'steer' && behavior !== 'followUp') {
      throw new BridgeError(ErrorCode.BAD_STATE, `会话 ${this.#key} 正在运行，需先中断或排队`);
    }
    const client = await this.#ensureClient();
    // 排队消息要等的是下一轮，不是当前这轮，所以不挂 settled 等待
    const waiter = streaming
      ? null
      : this.#waitSettled(timeoutMs ?? this.#options.promptTimeoutMs ?? 300000);
    // 斜杠命令可能是扩展命令，执行期间会弹对话框等人操作，不能用 30s 的提交超时
    const isSlashCommand = typeof message === 'string' && message.trimStart().startsWith('/');
    const submitTimeout = isSlashCommand
      ? Math.max(this.#options.commandTimeoutMs ?? 30000, 600000)
      : this.#options.commandTimeoutMs ?? 30000;
    try {
      const disposition = await withTimeout(
        client.prompt(message, images, behavior),
        submitTimeout,
        'prompt 提交',
      );
      if (streaming || disposition === 'handled' || disposition === 'queued') {
        if (waiter) this.#settle(waiter);
        return { disposition, settled: false };
      }
      await waiter.promise;
      return { disposition, settled: true };
    } catch (err) {
      const error = normalizeError(err, ErrorCode.COMMAND_FAILED);
      if (error.code === ErrorCode.TIMEOUT) {
        // 心跳超时只说明长时间没有事件，不代表 pi 停了：进程活着就保持 streaming，死了由存活探测拉回
        this.#checkAlive();
      }
      if (error.code === ErrorCode.PROCESS_EXITED) {
        this.#discardClient();
      }
      if (waiter) this.#settle(waiter, error);
      throw error;
    }
  }

  async abort() {
    if (!this.#client) return;
    try {
      await withTimeout(this.#client.abort(), this.#options.abortTimeoutMs ?? 15000, 'pi 中断');
    } catch (err) {
      // 中断失败往往是进程已经不响应了，直接丢弃客户端，避免状态卡在 streaming
      this.#discardClient();
      throw normalizeError(err, ErrorCode.COMMAND_FAILED);
    }
  }

  async getState() {
    if (!this.#client) return null;
    return this.#client.getState();
  }

  async getMessages() {
    const client = await this.#ensureClient();
    return client.getMessages();
  }

  async setModel(provider, model) {
    const client = await this.#ensureClient();
    return client.setModel(provider, model);
  }

  async setThinking(level) {
    const client = await this.#ensureClient();
    await client.setThinkingLevel(level);
    return { level };
  }

  async compact(instructions) {
    if (this.#state === SessionState.STREAMING) {
      throw new BridgeError(ErrorCode.BAD_STATE, `会话 ${this.#key} 正在运行，需先中断再压缩`);
    }
    const client = await this.#ensureClient();
    try {
      return await withTimeout(
        client.compact(instructions || undefined),
        this.#options.compactTimeoutMs ?? 600000,
        '压缩上下文',
      );
    } catch (err) {
      throw normalizeError(err, ErrorCode.COMMAND_FAILED);
    }
  }

  async setName(name) {
    const client = await this.#ensureClient();
    await client.setSessionName(name);
    return { name };
  }

  // fork / clone 会让 pi 切到新的会话文件，旧 sessionId 立刻作废
  async #syncIdentity() {
    const state = await this.#client.getState();
    this.#sessionId = state?.sessionId ?? null;
    this.#sessionFile = state?.sessionFile ?? null;
    if (this.#sessionId) this.#resumeId = this.#sessionId;
    return { sessionId: this.#sessionId, sessionFile: this.#sessionFile };
  }

  async forkMessages() {
    const client = await this.#ensureClient();
    return client.getForkMessages();
  }

  async fork(entryId) {
    const client = await this.#ensureClient();
    const timeout = this.#options.forkTimeoutMs ?? 60000;
    try {
      const result = await withTimeout(client.fork(entryId), timeout, '分叉会话');
      if (result?.cancelled) return { cancelled: true };
      return { cancelled: false, text: result?.text ?? '', ...(await this.#syncIdentity()) };
    } catch (err) {
      throw normalizeError(err, ErrorCode.COMMAND_FAILED);
    }
  }

  async clone() {
    const client = await this.#ensureClient();
    const timeout = this.#options.forkTimeoutMs ?? 60000;
    try {
      const result = await withTimeout(client.clone(), timeout, '复制会话');
      if (result?.cancelled) return { cancelled: true };
      return { cancelled: false, ...(await this.#syncIdentity()) };
    } catch (err) {
      throw normalizeError(err, ErrorCode.COMMAND_FAILED);
    }
  }

  async tree() {
    const client = await this.#ensureClient();
    return client.getTree();
  }

  // RpcClient 1.7 没有公开的扩展 UI 回应方法，只能直接往子进程 stdin 写 extension_ui_response 帧。
  // 不能进 manager 的 prompt 队列：prompt 会一直等 settled，排在其后的回应永远发不出去。
  async respondUi(id, response = {}) {
    const client = await this.#ensureClient();
    if (!this.#pendingUi.has(id)) {
      throw new BridgeError(ErrorCode.BAD_STATE, `交互请求已失效: ${id}`);
    }
    const stdin = client.process?.stdin ?? client.child?.stdin ?? null;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw new BridgeError(
        ErrorCode.BAD_STATE,
        '无法回应扩展交互：当前 pi 版本的 RpcClient 没有暴露子进程 stdin',
      );
    }
    const frame = JSON.stringify({ type: 'extension_ui_response', id, ...response }) + '\n';
    // 独立写入链：本通道的帧不互相穿插，也不与 RpcClient 的调用写交错；先吞掉前一帧的错误
    this.#stdinChain = this.#stdinChain.catch(() => {}).then(
      () =>
        new Promise((resolve, reject) => {
          stdin.write(frame, (err) => (err ? reject(err) : resolve(undefined)));
        }),
    );
    await this.#stdinChain;
    this.#pendingUi.delete(id);
    this.#resumeSettleTimers();
    return { id };
  }

  async exportHtml(outputPath) {
    const client = await this.#ensureClient();
    return client.exportHtml(outputPath ?? undefined);
  }

  async stats() {
    const client = await this.#ensureClient();
    return client.getSessionStats();
  }

  async clearQueue() {
    const client = await this.#ensureClient();
    return client.clearQueue();
  }

  async meta() {
    const client = await this.#ensureClient();
    const [state, models, thinkingLevels, commands] = await Promise.all([
      client.getState(),
      client.getAvailableModels(),
      client.getAvailableThinkingLevels(),
      client.getCommands(),
    ]);
    return {
      model: toModelInfo(state?.model),
      thinkingLevel: state?.thinkingLevel ?? 'off',
      models: (models ?? []).map(toModelInfo).filter(Boolean),
      thinkingLevels: thinkingLevels ?? [],
      commands: (commands ?? []).map((command) => ({
        name: command.name,
        description: command.description ?? '',
        source: command.source ?? 'extension',
      })),
    };
  }

  async stop() {
    this.#stopWatchdog();
    if (this.#unsubscribe) {
      this.#unsubscribe();
      this.#unsubscribe = null;
    }
    if (this.#client) {
      try {
        await withTimeout(this.#client.stop(), this.#options.stopTimeoutMs ?? 8000, 'pi 停止');
      } catch {
        this.#setState(SessionState.STOPPED);
        this.#emit({ kind: 'stopped' });
        return;
      }
    }
    this.#setState(SessionState.STOPPED);
    this.#emit({ kind: 'stopped' });
  }

  getStderr() {
    return this.#client?.getStderr?.() ?? '';
  }

  async #ensureClient() {
    if (this.#client) return this.#client;
    const piInfo = this.#options.piInfo ?? resolvePi();
    const sdk = await loadSdk(piInfo);
    const { RpcClient } = sdk;
    if (typeof RpcClient !== 'function') {
      throw new BridgeError(ErrorCode.PI_START_FAILED, 'SDK 未导出 RpcClient');
    }
    const client = new RpcClient({
      cliPath: piInfo.cliEntry,
      cwd: this.#options.cwd,
      env: this.#options.env,
      provider: this.#options.provider,
      model: this.#options.model,
      // 重建时用恢复点接回原会话；#discardClient 只清当前 id，不动恢复点
      args: resolveArgs({ ...this.#options, sessionId: this.#options.sessionId || this.#resumeId || undefined }),
    });
    // 订阅必须早于任何 prompt，否则会漏掉 message_start 与极快的 agent_settled
    this.#unsubscribe = client.onEvent((raw) => this.#handleRaw(raw));
    this.#client = client;
    this.#startWatchdog();
    return client;
  }

  // 子进程 exit 时上游只 reject 等待中的请求、不发事件，只能自己轮询存活
  #startWatchdog() {
    if (this.#watchdog) return;
    const interval = this.#options.aliveCheckMs ?? 1000;
    this.#watchdog = setInterval(() => this.#checkAlive(), interval);
    this.#watchdog.unref?.();
  }

  #stopWatchdog() {
    if (!this.#watchdog) return;
    clearInterval(this.#watchdog);
    this.#watchdog = null;
  }

  #checkAlive() {
    const proc = this.#client?.process ?? this.#client?.child ?? null;
    if (!proc) return;
    if (proc.exitCode === null && !proc.signalCode) return;
    this.#discardClient(`pi 进程已退出（code=${proc.exitCode ?? '?'}）`);
  }

  #handleRaw(raw) {
    if (raw.type === 'extension_ui_request') {
      this.#applyUi(raw);
      // 只有对话框要保持待回应状态，一次性通知不占位
      if (DIALOG_METHODS.has(raw.method)) {
        this.#pendingUi.set(raw.id, raw);
        this.#pauseSettleTimers();
      }
    }
    // 有事件就说明 pi 还活着，等待中的计时重新起
    this.#touchWaiters();
    const ev = mapEvent(raw);
    if (!ev) return;
    if (ev.kind === 'run_start') this.#setState(SessionState.STREAMING);
    if (ev.kind === 'settled') {
      this.#setState(SessionState.READY);
      // 不清 pendingUi：扩展命令的对话框可能跨过 settled 仍在等人回答
      this.#settleAll();
    }
    this.#emit(ev);
  }

  #applyUi(raw) {
    if (raw.method === 'setStatus') {
      const key = 'status:' + raw.statusKey;
      const value = raw.status ?? raw.statusText ?? raw.value ?? raw.text;
      if (value === undefined || value === null) this.#uiState.delete(key);
      else this.#uiState.set(key, value);
    } else if (raw.method === 'setWidget') {
      const key = 'widget:' + raw.widgetKey;
      if (!raw.widgetLines || raw.widgetLines.length === 0) this.#uiState.delete(key);
      else this.#uiState.set(key, raw.widgetLines);
    }
  }

  #waitSettled(ms) {
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const waiter = { promise, resolveFn, rejectFn, done: false, ms, timer: null };
    this.#settleWaiters.push(waiter);
    waiter.timer = setTimeout(() => {
      this.#settle(
        waiter,
        new BridgeError(
          ErrorCode.TIMEOUT,
          `超过 ${Math.round(ms / 1000)} 秒没有任何事件，pi 可能仍在后台执行（可中断）`,
        ),
      );
    }, ms);
    promise.catch(() => {});
    return waiter;
  }

  // 扩展弹出对话框时，等的是人，不该被 prompt 超时打断
  #pauseSettleTimers() {
    for (const waiter of this.#settleWaiters) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
        waiter.timer = null;
      }
    }
  }

  #resumeSettleTimers() {
    for (const waiter of this.#settleWaiters) {
      if (waiter.done || waiter.timer) continue;
      const ms = waiter.ms ?? this.#options.promptTimeoutMs ?? 300000;
      waiter.timer = setTimeout(() => {
        this.#settle(
          waiter,
          new BridgeError(
            ErrorCode.TIMEOUT,
            `超过 ${Math.round(ms / 1000)} 秒没有任何事件，pi 可能仍在后台执行（可中断）`,
          ),
        );
      }, ms);
    }
  }

  // 心跳：每收到事件就把等待计时推后，长任务不因总时长被判死
  #touchWaiters() {
    for (const waiter of this.#settleWaiters) {
      // timer 为空表示计时被对话框暂停，此时不重新开表
      if (waiter.done || !waiter.timer) continue;
      clearTimeout(waiter.timer);
      const ms = waiter.ms ?? this.#options.promptTimeoutMs ?? 300000;
      waiter.timer = setTimeout(() => {
        this.#settle(
          waiter,
          new BridgeError(
            ErrorCode.TIMEOUT,
            `超过 ${Math.round(ms / 1000)} 秒没有任何事件，pi 可能仍在后台执行（可中断）`,
          ),
        );
      }, ms);
    }
  }

  #settle(waiter, err) {
    if (!waiter || waiter.done) return;
    waiter.done = true;
    clearTimeout(waiter.timer);
    const idx = this.#settleWaiters.indexOf(waiter);
    if (idx >= 0) this.#settleWaiters.splice(idx, 1);
    if (err) waiter.rejectFn(err);
    else waiter.resolveFn();
  }

  #settleAll(err) {
    for (const waiter of [...this.#settleWaiters]) this.#settle(waiter, err);
  }

  #discardClient(reason = '会话已重置') {
    this.#stopWatchdog();
    if (this.#unsubscribe) {
      this.#unsubscribe();
      this.#unsubscribe = null;
    }
    const wasConnected = Boolean(this.#client);
    this.#client = null;
    this.#sessionId = null;
    this.#sessionFile = null;
    this.#uiState.clear();
    this.#pendingUi.clear();
    this.#setState(SessionState.IDLE);
    this.#settleAll(new BridgeError(ErrorCode.PROCESS_EXITED, 'pi 进程已退出，会话已重置'));
    if (wasConnected) this.#emit({ kind: 'crashed', reason });
  }

  #setState(next) {
    if (this.#state === next) return;
    this.#state = next;
  }

  #emit(ev) {
    for (const listener of this.#listeners) {
      try {
        listener(ev);
      } catch {
        // 监听器异常不得影响事件流
      }
    }
  }
}
