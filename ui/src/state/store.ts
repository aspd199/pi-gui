import { stripAnsi } from '../lib/ansi.ts';

export type ToolStatus = 'running' | 'done';

export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | {
      kind: 'tool';
      callId: string;
      name: string;
      args: unknown;
      output: string;
      isError: boolean;
      durationMs?: number;
      status: ToolStatus;
    }
  | {
      kind: 'bash';
      command: string;
      output: string;
      running: boolean;
      excludeFromContext: boolean;
      exitCode: number | null;
      cancelled: boolean;
      truncated: boolean;
      fullOutputPath: string | null;
      fullOutputError: string | null;
      error: string | null;
    };

export type BashBlock = Extract<Block, { kind: 'bash' }>;

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'toolResult' | 'bash';
  blocks: Block[];
  streaming?: boolean;
  // 用户中断 / 进程崩溃导致这一轮没跑完
  interrupted?: boolean;
  model?: string;
  // pi 的 assistant 消息带 stopReason，error 时正文为空、原因只在 errorMessage 里
  stopReason?: string;
  errorMessage?: string;
  // 自动重试挂起的失败尝试：重试期间不显示，成功后被回复取代，最终失败时恢复显示
  retrying?: boolean;
  usage?: { input: number; output: number; totalTokens: number };
  timestamp?: number;
  durationMs?: number;
}

export interface RetryState {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  errorMessage: string;
}

// 运行中通过引导 / 排队提交、但 pi 尚未送达的消息
export interface PromptQueue {
  steering: string[];
  followUp: string[];
}

const emptyQueue = (): PromptQueue => ({ steering: [], followUp: [] });

function queueFrom(raw: any): PromptQueue {
  return {
    steering: Array.isArray(raw?.steering) ? raw.steering.map(String) : [],
    followUp: Array.isArray(raw?.followUp) ? raw.followUp.map(String) : [],
  };
}

export interface AppState {
  messages: ChatMessage[];
  streaming: boolean;
  status: string;
  widgets: Record<string, string[]>;
  error: string | null;
  runStartedAt: number | null;
  retry: RetryState | null;
  pendingUi: UiRequest[];
  notice: { seq: number; text: string; level: string } | null;
  queue: PromptQueue;
}

// 扩展通过 extension_ui_request 要用户回答的对话框；notice 是长文本通知的只读弹层
export interface UiRequest {
  id: string;
  method: 'select' | 'confirm' | 'input' | 'editor' | 'notice';
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
}

export const initialState: AppState = {
  messages: [],
  streaming: false,
  status: '',
  widgets: {},
  error: null,
  runStartedAt: null,
  retry: null,
  pendingUi: [],
  notice: null,
  queue: emptyQueue(),
};

let messageSeq = 0;
function nextId(prefix: string): string {
  messageSeq += 1;
  return `${prefix}-${messageSeq}`;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: any) => (typeof part === 'string' ? part : part?.type === 'text' ? part.text ?? '' : ''))
    .join('');
}

export function blocksFromContent(content: unknown): Block[] {
  if (typeof content === 'string') return content ? [{ kind: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: Block[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && part.text) blocks.push({ kind: 'text', text: part.text });
    else if (part.type === 'thinking' && part.thinking) blocks.push({ kind: 'thinking', text: stripAnsi(part.thinking) });
    else if (part.type === 'toolCall') {
      blocks.push({
        kind: 'tool',
        callId: part.id ?? nextId('call'),
        name: part.name ?? 'tool',
        args: part.arguments ?? null,
        output: '',
        isError: false,
        status: 'running',
      });
    }
  }
  return blocks;
}

function bashBlock({ command, ...rest }: Partial<BashBlock> & { command: string }): BashBlock {
  return {
    kind: 'bash',
    command,
    output: '',
    running: false,
    excludeFromContext: false,
    exitCode: null,
    cancelled: false,
    truncated: false,
    fullOutputPath: null,
    fullOutputError: null,
    error: null,
    ...rest,
  };
}

function bashMessageFromPi(raw: any): ChatMessage {
  return {
    id: nextId('bash'),
    role: 'bash',
    timestamp: parseTimestamp(raw.timestamp),
    blocks: [
      bashBlock({
        command: String(raw.command ?? ''),
        output: typeof raw.output === 'string' ? raw.output : '',
        excludeFromContext: Boolean(raw.excludeFromContext),
        exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
        cancelled: Boolean(raw.cancelled),
        truncated: Boolean(raw.truncated),
        fullOutputPath: typeof raw.fullOutputPath === 'string' ? raw.fullOutputPath : null,
        fullOutputError: typeof raw.fullOutputError === 'string' ? raw.fullOutputError : null,
      }),
    ],
  };
}

export function messageFromPi(raw: any): ChatMessage | null {
  const role = raw?.role;
  if (role === 'bashExecution') return bashMessageFromPi(raw);
  if (role !== 'user' && role !== 'assistant' && role !== 'toolResult') return null;
  return {
    id: nextId(role),
    role,
    blocks: blocksFromContent(raw.content),
    model: role === 'assistant' ? raw.model : undefined,
    stopReason: role === 'assistant' ? raw.stopReason : undefined,
    errorMessage: role === 'assistant' ? raw.errorMessage : undefined,
    usage: raw.usage
      ? { input: raw.usage.input ?? 0, output: raw.usage.output ?? 0, totalTokens: raw.usage.totalTokens ?? 0 }
      : undefined,
    timestamp: parseTimestamp(raw.timestamp),
  };
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

// 耗时按「上一条用户消息 → 这条助手消息」算；工具调用期间的多条助手消息各自累计到当下
function withDurations(messages: ChatMessage[]): ChatMessage[] {
  let lastUserAt: number | undefined;
  return messages.map((message) => {
    if (message.role === 'user') {
      lastUserAt = message.timestamp;
      return message;
    }
    if (message.role !== 'assistant' || message.durationMs != null) return message;
    if (message.timestamp == null || lastUserAt == null) return message;
    return { ...message, durationMs: Math.max(0, message.timestamp - lastUserAt) };
  });
}

export function hydrate(messages: unknown[]): ChatMessage[] {
  let out: ChatMessage[] = [];
  for (const raw of messages) {
    const role = (raw as any)?.role;
    if (role === 'toolResult') {
      out = attachToolResult(out, raw as any);
      continue;
    }
    const message = messageFromPi(raw);
    if (message) out = [...out, message];
  }
  return withDurations(out);
}

function isRunningBashMessage(message: ChatMessage): boolean {
  return message.role === 'bash' && message.blocks.some((block) => block.kind === 'bash' && block.running);
}

function findRunningBash(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isRunningBashMessage(messages[i])) return i;
  }
  return -1;
}

export function isBashRunning(messages: ChatMessage[]): boolean {
  return findRunningBash(messages) >= 0;
}

// toolResult 是独立消息，需要回填到发起调用的那个工具块上
export function attachToolResult(messages: ChatMessage[], raw: any): ChatMessage[] {
  const callId = raw?.toolCallId;
  const output = textOf(raw?.content);
  let matched = false;

  const next = messages.map((message) => {
    const index = message.blocks.findIndex((block) => block.kind === 'tool' && block.callId === callId);
    if (index < 0) return message;
    matched = true;
    const blocks = message.blocks.slice();
    const block = blocks[index] as Extract<Block, { kind: 'tool' }>;
    blocks[index] = {
      ...block,
      output,
      isError: Boolean(raw.isError),
      durationMs: raw.durationMs,
      status: 'done',
    };
    return { ...message, blocks };
  });

  if (matched) return next;
  return [...next, { id: nextId('toolResult'), role: 'toolResult', blocks: [{ kind: 'text', text: output }] }];
}

// 流式中的助手消息不一定在末尾：运行中执行的 bash 会插在其后
function findStreamingAssistant(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'assistant' && messages[i].streaming) return i;
  }
  return -1;
}

function withLive(messages: ChatMessage[], update: (message: ChatMessage) => ChatMessage): ChatMessage[] {
  const index = findStreamingAssistant(messages);
  if (index >= 0) {
    const next = messages.slice();
    next[index] = update(messages[index]);
    return next;
  }
  return [...messages, update({ id: nextId('live'), role: 'assistant', blocks: [], streaming: true })];
}

function appendDelta(message: ChatMessage, kind: 'text' | 'thinking', delta: string): ChatMessage {
  const blocks = message.blocks.slice();
  const last = blocks[blocks.length - 1];
  if (last && last.kind === kind) blocks[blocks.length - 1] = { ...last, text: last.text + delta };
  else blocks.push({ kind, text: delta });
  return { ...message, blocks };
}

function upsertTool(
  message: ChatMessage,
  callId: string,
  patch: Partial<Extract<Block, { kind: 'tool' }>>,
): ChatMessage {
  const blocks = message.blocks.slice();
  const index = blocks.findIndex((block) => block.kind === 'tool' && block.callId === callId);
  if (index < 0) {
    blocks.push({
      kind: 'tool',
      callId,
      name: patch.name ?? 'tool',
      args: patch.args ?? null,
      output: patch.output ?? '',
      isError: Boolean(patch.isError),
      durationMs: patch.durationMs,
      status: patch.status ?? 'running',
    });
  } else {
    const current = blocks[index] as Extract<Block, { kind: 'tool' }>;
    blocks[index] = { ...current, ...patch };
  }
  return { ...message, blocks };
}

function releaseRetrying(messages: ChatMessage[]): ChatMessage[] {
  if (!messages.some((m) => m.retrying)) return messages;
  return messages.map((m) => (m.retrying ? { ...m, retrying: false } : m));
}

// 重试已经产出新内容：清掉提示条，并丢弃被挂起的旧失败尝试
function clearRetry(state: AppState): AppState {
  if (!state.retry && !state.messages.some((m) => m.retrying)) return state;
  return { ...state, retry: null, messages: state.messages.filter((m) => !m.retrying) };
}

export type AppAction =
  | { type: 'reset' }
  | { type: 'hydrate'; messages: unknown[] }
  | { type: 'resume_streaming'; queue?: PromptQueue }
  | { type: 'prepend'; messages: unknown[] }
  | { type: 'event'; event: any }
  | { type: 'ui_answer'; id: string }
  | { type: 'interrupt_run' }
  | { type: 'error'; message: string | null };

export function reducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'reset':
      return { ...initialState };
    case 'hydrate': {
      // 历史补全只换消息，保留已从 OPEN 恢复的运行中状态与排队消息；运行中的 bash 尚未写入会话文件
      const base = hydrate(action.messages);
      const running = state.messages.filter(isRunningBashMessage);
      return {
        ...initialState,
        messages: running.length > 0 ? [...base, ...running] : base,
        streaming: state.streaming,
        runStartedAt: state.runStartedAt,
        queue: state.queue,
      };
    }
    case 'resume_streaming': {
      const next = state.streaming
        ? state
        : { ...state, streaming: true, runStartedAt: state.runStartedAt ?? Date.now() };
      if (!action.queue) return next;
      return { ...next, queue: queueFrom(action.queue) };
    }
    case 'prepend': {
      const older = hydrate(action.messages);
      if (older.length === 0) return state;
      return { ...state, messages: withDurations([...older, ...state.messages]) };
    }
    case 'error':
      return { ...state, error: action.message };
    case 'ui_answer':
      return { ...state, pendingUi: state.pendingUi.filter((item) => item.id !== action.id) };
    case 'interrupt_run': {
      // 用户点停止，或下游（桥接 / pi）已换人：本地必须收尾，否则停止按钮变成点了只报错的僵尸
      if (!state.streaming) return state;
      const messages = releaseRetrying(
        state.messages.map((m) => (m.streaming ? { ...m, streaming: false, interrupted: true } : m)),
      );
      return { ...state, messages, streaming: false, runStartedAt: null, retry: null };
    }
    case 'event':
      return applyEvent(state, action.event);
    default:
      return state;
  }
}

export function applyEvent(state: AppState, event: any): AppState {
  // 不依赖 auto_retry_end 也能收尾：重试后的新消息一开始产出就说明这次重试已生效
  if (state.retry) {
    if (event?.kind === 'text' || event?.kind === 'thinking' || event?.kind === 'tool_start') {
      state = clearRetry(state);
    } else if (event?.kind === 'message_start' && event.role === 'assistant') {
      state = clearRetry(state);
    } else if (event?.kind === 'message_end') {
      const rawMessage = event.message ?? event.raw?.message;
      if (rawMessage?.role === 'assistant' && rawMessage?.stopReason !== 'error') state = clearRetry(state);
    }
  }
  switch (event?.kind) {
    case 'run_start':
      // 新一轮开始意味着上一轮遗留的对话框已经作废
      return { ...state, streaming: true, runStartedAt: Date.now(), error: null, pendingUi: [] };

    case 'queue':
      return { ...state, queue: queueFrom(event) };

    case 'message_start': {
      if (event.role !== 'assistant') return state;
      // 新一轮助手消息开始：上一轮消息到此为止，后续增量另起一条，避免被下一轮的规范消息覆盖
      const index = findStreamingAssistant(state.messages);
      if (index < 0) return state;
      const messages = state.messages.slice();
      messages[index] = { ...messages[index], streaming: false };
      return { ...state, messages };
    }

    case 'text':
      return { ...state, messages: withLive(state.messages, (m) => appendDelta(m, 'text', event.delta ?? '')) };

    case 'thinking':
      return { ...state, messages: withLive(state.messages, (m) => appendDelta(m, 'thinking', event.delta ?? '')) };

    case 'tool_start':
      return {
        ...state,
        messages: withLive(state.messages, (m) =>
          upsertTool(m, event.callId, { name: event.tool, args: event.raw?.args ?? null, status: 'running' }),
        ),
      };

    case 'tool_update':
      return {
        ...state,
        messages: withLive(state.messages, (m) =>
          upsertTool(m, event.callId, { output: textOf(event.raw?.partialResult?.content), status: 'running' }),
        ),
      };

    case 'tool_end':
      return {
        ...state,
        messages: withLive(state.messages, (m) =>
          upsertTool(m, event.callId, {
            output: textOf(event.raw?.result?.content),
            isError: Boolean(event.raw?.isError),
            durationMs: event.raw?.durationMs,
            status: 'done',
          }),
        ),
      };

    case 'run_end': {
      // agent_end 只收口消息；本轮真正结束以 settled 为准（两者之间可能还有压缩等收尾工作）
      if (event.willRetry) return state;
      const messages = state.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m));
      return { ...state, messages };
    }

    case 'retry_start': {
      // 挂起上一次失败：只保留最新一条，避免每次重试都在会话里堆一条空消息
      const messages = state.messages.filter((m) => !m.retrying);
      const lastIndex = messages.length - 1;
      const last = messages[lastIndex];
      const pending =
        last && last.role === 'assistant' && last.stopReason === 'error'
          ? [...messages.slice(0, lastIndex), { ...last, streaming: false, retrying: true }]
          : messages;
      return {
        ...state,
        messages: pending,
        retry: {
          attempt: Number(event.attempt ?? 0),
          maxAttempts: Number(event.maxAttempts ?? 0),
          delayMs: Number(event.delayMs ?? 0),
          errorMessage: String(event.errorMessage ?? ''),
        },
      };
    }

    case 'retry_end': {
      // 成功由新回复取代挂起的失败；最终失败保留最新失败消息，若它就是挂起的那条则恢复显示
      const lastIndex = state.messages.length - 1;
      const messages: ChatMessage[] = [];
      state.messages.forEach((m, index) => {
        if (!m.retrying) messages.push(m);
        else if (!event.success && index === lastIndex) messages.push({ ...m, retrying: false });
      });
      return { ...state, messages, retry: null };
    }

    case 'message_end': {
      const raw = event.message ?? event.raw?.message;
      if (!raw) return state;
      if (raw.role === 'system') return state;
      if (raw.role === 'toolResult') {
        return { ...state, messages: attachToolResult(state.messages, raw) };
      }
      const message = messageFromPi(raw);
      if (!message) return state;

      const liveIndex = findStreamingAssistant(state.messages);
      if (message.role === 'assistant' && liveIndex >= 0) {
        const live = state.messages[liveIndex];
        // 流式增量已经铺好工具块，用规范消息覆盖正文但保留工具结果
        const merged = message.blocks.map((block) => {
          if (block.kind !== 'tool') return block;
          const liveBlock = live.blocks.find((b) => b.kind === 'tool' && b.callId === block.callId);
          return liveBlock && liveBlock.kind === 'tool' && liveBlock.output
            ? { ...block, ...liveBlock, status: liveBlock.status }
            : block;
        });
        // 早一轮助手消息的工具块不在本轮规范消息里，按发生顺序补回，否则最终 message_end 会把它们抹掉
        const canonicalCallIds = new Set(
          message.blocks.filter((block) => block.kind === 'tool').map((block) => block.callId),
        );
        const carried = live.blocks.filter(
          (block) => block.kind === 'tool' && !canonicalCallIds.has(block.callId),
        );
        // 沿用 live 的 id 并保留 streaming：换 id 会让整块重挂载，光标也会闪一下断掉
        const messages = state.messages.slice();
        messages[liveIndex] = {
          ...message,
          id: live.id,
          streaming: state.streaming,
          blocks: [...carried, ...merged],
        };
        return { ...state, messages: withDurations(messages) };
      }
      return { ...state, messages: withDurations([...state.messages, message]) };
    }

    case 'settled': {
      let messages = releaseRetrying(
        state.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
      );
      if (event.aborted) {
        // 用户中断与正常结束在事件里只差这一个字段，不打标记就完全看不出来
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i].role !== 'assistant') continue;
          messages = messages.slice();
          messages[i] = { ...messages[i], interrupted: true };
          break;
        }
      }
      // 空回复通常是失败：留一条什么都没有的消息纯属噪音；带 errorMessage 的要留下说明原因
      messages = messages.filter(
        (m) => !(m.role === 'assistant' && m.blocks.length === 0 && !m.errorMessage),
      );
      // 注意：不在这里清 pendingUi，扩展命令的对话框可能跨过 settled 仍在等待回答
      return { ...state, messages, streaming: false, runStartedAt: null, retry: null, queue: emptyQueue() };
    }

    case 'stalled': {
      // 静默超时只提醒不结束本轮：会话可能正在跑长工具，停止按钮与 streaming 状态都要保留
      const seconds = Math.round(Number(event.ms ?? 0) / 1000);
      return {
        ...state,
        notice: {
          seq: (state.notice?.seq ?? 0) + 1,
          text: `超过 ${seconds} 秒没有任何事件，pi 可能仍在后台执行（可中断）`,
          level: 'warning',
        },
      };
    }

    case 'bash_start': {
      // 同一会话同时只跑一条 bash；重复的开始事件不叠第二条
      if (findRunningBash(state.messages) >= 0) return state;
      const output = typeof event.output === 'string' ? event.output : '';
      return {
        ...state,
        messages: [
          ...state.messages,
          {
            id: nextId('bash'),
            role: 'bash',
            timestamp: Date.now(),
            blocks: [
              bashBlock({
                command: String(event.command ?? ''),
                excludeFromContext: Boolean(event.excludeFromContext),
                output,
                running: true,
              }),
            ],
          },
        ],
      };
    }

    case 'bash_update': {
      const delta = String(event.delta ?? '');
      if (!delta) return state;
      const index = findRunningBash(state.messages);
      if (index < 0) return state;
      const message = state.messages[index];
      const blocks = message.blocks.map((block) =>
        block.kind === 'bash' ? { ...block, output: block.output + delta } : block,
      );
      const messages = state.messages.slice();
      messages[index] = { ...message, blocks };
      return { ...state, messages };
    }

    case 'bash_end': {
      const index = findRunningBash(state.messages);
      if (index < 0) return state;
      const message = state.messages[index];
      const blocks = message.blocks.map((block) => {
        if (block.kind !== 'bash') return block;
        return {
          ...block,
          running: false,
          output: typeof event.output === 'string' ? event.output : block.output,
          exitCode: typeof event.exitCode === 'number' ? event.exitCode : null,
          cancelled: Boolean(event.cancelled),
          truncated: Boolean(event.truncated),
          fullOutputPath: typeof event.fullOutputPath === 'string' ? event.fullOutputPath : null,
          fullOutputError: typeof event.fullOutputError === 'string' ? event.fullOutputError : null,
          error: event.error ? String(event.error) : null,
        };
      });
      const messages = state.messages.slice();
      messages[index] = { ...message, blocks };
      return { ...state, messages };
    }

    case 'crashed': {
      const messages = releaseRetrying(
        state.messages.map((m) => {
          if (m.streaming) return { ...m, streaming: false, interrupted: true };
          if (!isRunningBashMessage(m)) return m;
          return {
            ...m,
            blocks: m.blocks.map((block) =>
              block.kind === 'bash' && block.running
                ? { ...block, running: false, cancelled: true, error: String(event.reason ?? 'pi 进程已退出') }
                : block,
            ),
          };
        }),
      );
      return {
        ...state,
        messages,
        streaming: false,
        runStartedAt: null,
        retry: null,
        pendingUi: [],
        queue: emptyQueue(),
        error: String(event.reason ?? 'pi 进程已退出'),
      };
    }

    case 'ui': {
      const payload = event.payload ?? {};
      if (event.method === 'setStatus') {
        const value = payload.status ?? payload.statusText ?? payload.value ?? payload.text;
        const status = stripAnsi(String(value ?? '')).trim();
        return { ...state, status };
      }
      if (event.method === 'setWidget') {
        const key = String(payload.widgetKey ?? 'widget');
        const widgets = { ...state.widgets };
        if (Array.isArray(payload.widgetLines) && payload.widgetLines.length) {
          widgets[key] = payload.widgetLines.map((line: string) => stripAnsi(line));
        } else {
          delete widgets[key];
        }
        return { ...state, widgets };
      }
      if (event.method === 'notify') {
        const text = stripAnsi(String(payload.message ?? '')).trim();
        if (!text) return state;
        const level = String(payload.notifyType ?? 'info');
        // 多行或较长的通知（例如 /mcp 的服务器清单）塞进 toast 看不清，改用弹层
        if (text.includes('\n') || text.length > 120) {
          const id = `notice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const long: UiRequest = { id, method: 'notice', title: '来自扩展', message: text };
          return {
            ...state,
            pendingUi: [...state.pendingUi.filter((item) => item.method !== 'notice'), long],
          };
        }
        return { ...state, notice: { seq: (state.notice?.seq ?? 0) + 1, text, level } };
      }
      if (
        payload.method === 'select' ||
        payload.method === 'confirm' ||
        payload.method === 'input' ||
        payload.method === 'editor'
      ) {
        const request: UiRequest = {
          id: String(payload.id),
          method: payload.method,
          title: String(payload.title ?? ''),
          message: payload.message ? String(payload.message) : undefined,
          options: Array.isArray(payload.options) ? payload.options.map((item: unknown) => String(item)) : undefined,
          placeholder: payload.placeholder ? String(payload.placeholder) : undefined,
          prefill: payload.prefill ? String(payload.prefill) : undefined,
        };
        const exists = state.pendingUi.some((item) => item.id === request.id);
        return {
          ...state,
          pendingUi: exists
            ? state.pendingUi.map((item) => (item.id === request.id ? request : item))
            : [...state.pendingUi, request],
        };
      }
      return state;
    }

    default:
      return state;
  }
}
