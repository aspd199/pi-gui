import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BridgeError, ErrorCode, normalizeError, withTimeout } from './errors.js';
import { loadSdk, resolvePi } from './resolve-pi.js';
import { readContext, writeEditedCopy, readRuntime } from './context.js';
import { guiDir } from './gui-config.js';

const PREAMBLE_EXTENSION = fileURLToPath(new URL('./preamble-extension.js', import.meta.url));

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
    case 'auto_retry_start':
      return {
        kind: 'retry_start',
        attempt: raw.attempt,
        maxAttempts: raw.maxAttempts,
        delayMs: raw.delayMs,
        errorMessage: String(raw.errorMessage ?? ''),
        raw: { type: raw.type },
      };
    case 'auto_retry_end':
      return {
        kind: 'retry_end',
        success: Boolean(raw.success),
        attempt: raw.attempt,
        finalError: raw.finalError == null ? null : String(raw.finalError),
        raw: { type: raw.type },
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
    case 'queue_update':
      return {
        kind: 'queue',
        steering: Array.isArray(raw.steering) ? raw.steering.map(String) : [],
        followUp: Array.isArray(raw.followUp) ? raw.followUp.map(String) : [],
        raw: { type: raw.type },
      };
    case 'tool_execution_start':
      return { kind: 'tool_start', tool: raw.toolName, callId: raw.toolCallId, raw };
    case 'tool_execution_update':
      return { kind: 'tool_update', tool: raw.toolName, callId: raw.toolCallId, raw };
    case 'tool_execution_end':
      return { kind: 'tool_end', tool: raw.toolName, callId: raw.toolCallId, raw };
    case 'bash_execution_update':
      return { kind: 'bash_update', id: raw.id ?? null, delta: String(raw.delta ?? '') };
    case 'extension_ui_request':
      return { kind: 'ui', method: raw.method, payload: raw, raw };
    case 'extension_error':
      // rpc-mode 直接 output 这一帧（不走 session.subscribe），字段为 extensionPath / event / error
      return {
        kind: 'extension_error',
        extensionPath: raw.extensionPath ?? null,
        hook: raw.event ?? null,
        error: String(raw.error ?? ''),
        raw: { type: raw.type },
      };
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

function normalizeBashResult(result) {
  return {
    output: typeof result?.output === 'string' ? result.output : '',
    exitCode: typeof result?.exitCode === 'number' ? result.exitCode : null,
    cancelled: Boolean(result?.cancelled),
    truncated: Boolean(result?.truncated),
    fullOutputPath: typeof result?.fullOutputPath === 'string' ? result.fullOutputPath : null,
    fullOutputError: typeof result?.fullOutputError === 'string' ? result.fullOutputError : null,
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
  #queue = { steering: [], followUp: [] };
  /** @type {{ id: string | null, command: string, excludeFromContext: boolean, output: string } | null} */
  #bash = null;
  #settleWaiters = [];
  #sessionId = null;
  #sessionFile = null;
  // 最近一次确认可用的会话 id：子进程退出后重建靠它接回原会话，否则会静默新建空会话
  #resumeId = null;
  #watchdog = null;
  #stdinChain = Promise.resolve();
  /** @type {{ args?: string[], cwd?: string | null, startedAt?: number, readyAt?: number, durationMs?: number, resumed?: boolean } | null} */
  #startup = null;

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

  // 排队中的引导 / 后续消息：pi 只在真正送达时才产出用户消息事件，切回会话靠它立即还原
  get queue() {
    return { steering: [...this.#queue.steering], followUp: [...this.#queue.followUp] };
  }

  get bashState() {
    if (!this.#bash) return null;
    return {
      command: this.#bash.command,
      excludeFromContext: this.#bash.excludeFromContext,
      output: this.#bash.output,
    };
  }

  get isBashRunning() {
    return this.#bash !== null;
  }

  // 最近一次启动的实况：参数、工作目录、耗时。已就绪的会话再次 start() 不会覆盖它
  get startup() {
    return this.#startup;
  }

  on(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start() {
    if (this.#state === SessionState.READY || this.#state === SessionState.STREAMING) return this;
    this.#setState(SessionState.STARTING);
    const startedAt = Date.now();
    try {
      const client = await this.#ensureClient();
      await withTimeout(client.start(), this.#options.startTimeoutMs ?? 20000, 'pi 启动');
      const state = await client.getState();
      this.#sessionId = state?.sessionId ?? null;
      this.#sessionFile = state?.sessionFile ?? null;
      if (this.#sessionId) this.#resumeId = this.#sessionId;
      this.#setState(SessionState.READY);
      const readyAt = Date.now();
      this.#startup = {
        ...(this.#startup ?? {}),
        startedAt,
        readyAt,
        durationMs: readyAt - startedAt,
      };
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

  async abortBash() {
    if (!this.#client) return;
    try {
      await withTimeout(this.#client.abortBash(), this.#options.abortTimeoutMs ?? 15000, '停止 bash');
    } catch (err) {
      throw normalizeError(err, ErrorCode.COMMAND_FAILED);
    }
  }

  // 与 TUI 的 ! / !! 命令同源：RPC 的 bash 命令，执行结果由 pi 自己记入会话
  /**
   * @param {string} command
   * @param {{ excludeFromContext?: boolean, timeoutMs?: number }} [options]
   */
  async bash(command, options = {}) {
    if (this.#state === SessionState.STOPPED) {
      throw new BridgeError(ErrorCode.BAD_STATE, `会话 ${this.#key} 已关闭`);
    }
    const text = String(command ?? '').trim();
    if (!text) throw new BridgeError(ErrorCode.BAD_STATE, 'bash 命令不能为空');
    if (this.#bash) {
      throw new BridgeError(ErrorCode.BAD_STATE, '已有 bash 命令在运行，先停止它再执行');
    }
    const run = { id: null, command: text, excludeFromContext: Boolean(options.excludeFromContext), output: '' };
    this.#bash = run;
    try {
      if (this.#state === SessionState.IDLE || this.#state === SessionState.ERROR) {
        await this.start();
      }
      const client = await this.#ensureClient();
      this.#emit({ kind: 'bash_start', command: run.command, excludeFromContext: run.excludeFromContext });
      const result = await this.#sendLong(
        client,
        { type: 'bash', command: run.command, excludeFromContext: run.excludeFromContext },
        options.timeoutMs ?? 0,
        'bash 命令',
        (id) => {
          run.id = id;
        },
      );
      const normalized = normalizeBashResult(result);
      this.#emit({ kind: 'bash_end', ...normalized, error: null });
      return normalized;
    } catch (err) {
      const error = normalizeError(err, ErrorCode.COMMAND_FAILED);
      if (error.code === ErrorCode.PROCESS_EXITED) this.#discardClient();
      this.#emit({
        kind: 'bash_end',
        output: run.output,
        exitCode: null,
        cancelled: false,
        truncated: false,
        fullOutputPath: null,
        fullOutputError: null,
        error: error.message,
      });
      throw error;
    } finally {
      if (this.#bash === run) this.#bash = null;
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
      return await this.#sendLong(
        client,
        { type: 'compact', customInstructions: instructions || undefined },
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

  async #contextSource() {
    const client = await this.#ensureClient();
    const state = await client.getState();
    const sessionFile = state?.sessionFile ?? this.#sessionFile;
    // 新会话在首条消息落盘前 getSessionFile() 已返回预定路径但文件尚不存在，存在性必须核对
    if (!sessionFile || !existsSync(sessionFile)) {
      throw new BridgeError(ErrorCode.BAD_STATE, '会话还没有落盘，先发一条消息再编辑上下文');
    }
    const tree = await client.getTree();
    return { client, sessionFile, leafId: tree?.leafId ?? null };
  }

  async contextRead() {
    const { sessionFile, leafId } = await this.#contextSource();
    const { branch, header, ...context } = readContext(sessionFile, leafId);
    return context;
  }

  // 副本先落盘再切换：写坏或校验失败时只删副本，原会话始终只读
  async contextApply(edits) {
    if (this.#state === SessionState.STREAMING) {
      throw new BridgeError(ErrorCode.BAD_STATE, `会话 ${this.#key} 正在运行，需先中断再应用上下文编辑`);
    }
    const { client, sessionFile, leafId } = await this.#contextSource();
    const context = readContext(sessionFile, leafId);
    const copy = writeEditedCopy({
      sourcePath: sessionFile,
      header: context.header,
      branch: context.branch,
      edits,
    });
    try {
      const switched = await withTimeout(
        client.switchSession(copy.path),
        this.#options.forkTimeoutMs ?? 60000,
        '切换到副本会话',
      );
      if (switched?.cancelled) {
        throw new BridgeError(ErrorCode.COMMAND_FAILED, '切换副本被扩展取消，副本已保留但未启用');
      }
    } catch (err) {
      throw normalizeError(err, ErrorCode.COMMAND_FAILED);
    }
    return { ...copy, ...(await this.#syncIdentity()) };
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
    const [state, models, thinkingLevels, commands, stats] = await Promise.all([
      client.getState(),
      client.getAvailableModels(),
      client.getAvailableThinkingLevels(),
      client.getCommands(),
      // 统计与 state 分开取：get_session_stats 要遍历会话条目，失败不应拖垮整个 meta
      client.getSessionStats().catch(() => null),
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
        // sourceInfo 是资源来源（路径 / 作用域 / 包来源），启动信息面板按它分组展示
        sourceInfo: command.sourceInfo
          ? {
              path: command.sourceInfo.path ?? '',
              source: command.sourceInfo.source ?? '',
              scope: command.sourceInfo.scope ?? '',
              origin: command.sourceInfo.origin ?? '',
            }
          : null,
      })),
      // 工具与 MCP 没有 RPC 接口，从会话记录的系统消息还原；新会话首条消息落盘前文件还不存在，跳过
      runtime: (() => {
        const sessionFile = state?.sessionFile ?? this.#sessionFile;
        return sessionFile && existsSync(sessionFile) ? readRuntime(sessionFile) : null;
      })(),
      session: {
        sessionId: state?.sessionId ?? null,
        sessionFile: state?.sessionFile ?? null,
        sessionName: state?.sessionName ?? null,
        messageCount: state?.messageCount ?? 0,
        pendingMessageCount: state?.pendingMessageCount ?? 0,
        autoCompaction: state?.autoCompactionEnabled ?? false,
        steeringMode: state?.steeringMode ?? '',
        followUpMode: state?.followUpMode ?? '',
        streaming: state?.isStreaming ?? false,
        compacting: state?.isCompacting ?? false,
      },
      stats: stats
        ? {
            tokens: {
              input: stats.tokens?.input ?? 0,
              output: stats.tokens?.output ?? 0,
              cacheRead: stats.tokens?.cacheRead ?? 0,
              cacheWrite: stats.tokens?.cacheWrite ?? 0,
              total: stats.tokens?.total ?? 0,
            },
            cost: stats.cost ?? 0,
            context: stats.contextUsage
              ? {
                  tokens: stats.contextUsage.tokens ?? null,
                  contextWindow: stats.contextUsage.contextWindow ?? 0,
                  percent: stats.contextUsage.percent ?? null,
                }
              : null,
            messages: {
              user: stats.userMessages ?? 0,
              assistant: stats.assistantMessages ?? 0,
              total: stats.totalMessages ?? 0,
            },
            toolCalls: stats.toolCalls ?? 0,
            toolResults: stats.toolResults ?? 0,
          }
        : null,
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

  // pi 的 RpcClient.send 对外部命令固定 30 秒即判响应超时，compact 等耗时模型调用的命令会在摘要返回前先被拒绝。
  // 复用客户端的请求表与写通道自行等待，超时时间由调用方控制。
  /**
   * @param {any} client
   * @param {Record<string, unknown>} command
   * @param {number} timeoutMs 0 表示不设超时，由 abort 或进程退出收尾
   * @param {string} label
   * @param {(id: string) => void} [onId]
   */
  async #sendLong(client, command, timeoutMs, label, onId) {
    const stdin = client.process?.stdin ?? client.child?.stdin ?? null;
    const pending = client.pendingRequests;
    const available =
      stdin &&
      !stdin.destroyed &&
      stdin.writable &&
      !client.exitError &&
      client.process?.exitCode === null &&
      pending instanceof Map &&
      typeof client.requestId === 'number';
    if (!available) {
      const response = await client.send(command);
      if (!response.success) throw new Error(response.error);
      return response.data;
    }
    const id = `req_${++client.requestId}`;
    onId?.(id);
    const reply = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        stdin.write(`${JSON.stringify({ ...command, id })}\n`, (error) => {
          if (error) reject(error);
        });
      } catch (error) {
        reject(error);
      }
    });
    try {
      const response = timeoutMs > 0 ? await withTimeout(reply, timeoutMs, label) : await reply;
      if (!response.success) throw new Error(response.error);
      return response.data;
    } finally {
      pending.delete(id);
    }
  }

  async #ensureClient() {
    if (this.#client) return this.#client;
    const piInfo = this.#options.piInfo ?? resolvePi();
    const sdk = await loadSdk(piInfo);
    const { RpcClient } = sdk;
    if (typeof RpcClient !== 'function') {
      throw new BridgeError(ErrorCode.PI_START_FAILED, 'SDK 未导出 RpcClient');
    }
    const sessionId = this.#options.sessionId || this.#resumeId || undefined;
    const args = [...resolveArgs({ ...this.#options, sessionId }), '--extension', PREAMBLE_EXTENSION];
    const client = new RpcClient({
      cliPath: piInfo.cliEntry,
      cwd: this.#options.cwd,
      env: {
        ...this.#options.env,
        PI_GUI_PREAMBLE_FILE: path.join(guiDir(), 'PREAMBLE.md'),
        PI_GUI_PI_ROOT: piInfo.packageRoot,
        PI_GUI_SESSION_NEW: sessionId ? '0' : '1',
      },
      provider: this.#options.provider,
      model: this.#options.model,
      // 重建时用恢复点接回原会话；#discardClient 只清当前 id，不动恢复点
      args,
    });
    this.#startup = {
      ...(this.#startup ?? {}),
      args,
      cwd: this.#options.cwd ?? null,
      resumed: Boolean(this.#options.sessionId || this.#resumeId),
    };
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
    if (ev.kind === 'bash_update') {
      // 迟到的其它 bash 更新（非本会话当前命令）不串到正在显示的命令上
      if (!this.#bash || (this.#bash.id !== null && ev.id !== this.#bash.id)) return;
      if (!ev.delta) return;
      this.#bash.output += ev.delta;
      this.#emit({ kind: 'bash_update', delta: ev.delta });
      return;
    }
    if (ev.kind === 'run_start') this.#setState(SessionState.STREAMING);
    if (ev.kind === 'queue') this.#queue = { steering: ev.steering, followUp: ev.followUp };
    if (ev.kind === 'settled') {
      this.#queue = { steering: [], followUp: [] };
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
    const waiter = {
      promise,
      resolveFn,
      rejectFn,
      done: false,
      paused: false,
      warned: false,
      ms,
      timer: null,
    };
    this.#settleWaiters.push(waiter);
    this.#armWaitTimer(waiter);
    promise.catch(() => {});
    return waiter;
  }

  // 静默到点只提示不判死：pi 可能正跑长工具，进程退出由存活探测收尾
  #armWaitTimer(waiter) {
    if (waiter.done || waiter.paused) return;
    const ms = waiter.ms ?? this.#options.promptTimeoutMs ?? 300000;
    waiter.timer = setTimeout(() => {
      waiter.timer = null;
      this.#checkAlive();
      if (waiter.done) return;
      if (!waiter.warned) {
        waiter.warned = true;
        this.#emit({ kind: 'stalled', ms, raw: { type: 'stalled', ms } });
      }
      this.#armWaitTimer(waiter);
    }, ms);
  }

  // 扩展弹出对话框时，等的是人，不该被静默计时打断
  #pauseSettleTimers() {
    for (const waiter of this.#settleWaiters) {
      waiter.paused = true;
      clearTimeout(waiter.timer);
      waiter.timer = null;
    }
  }

  #resumeSettleTimers() {
    for (const waiter of this.#settleWaiters) {
      waiter.paused = false;
      waiter.warned = false;
      this.#armWaitTimer(waiter);
    }
  }

  // 心跳：每收到事件就把静默计时推后并允许再次提醒
  #touchWaiters() {
    for (const waiter of this.#settleWaiters) {
      if (waiter.done || waiter.paused) continue;
      waiter.warned = false;
      clearTimeout(waiter.timer);
      this.#armWaitTimer(waiter);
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
    this.#queue = { steering: [], followUp: [] };
    this.#bash = null;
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
