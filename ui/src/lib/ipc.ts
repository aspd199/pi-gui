import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { MUTATING_METHODS } from '../../../bridge/contract.js';
import type { RuntimeInfo } from '../../../bridge/contract.js';

export { Method, MUTATING_METHODS } from '../../../bridge/contract.js';
export type {
  BashResult,
  BashRun,
  DirEntry,
  FileRefInfo,
  ConfigFileInfo,
  McpFileInfo,
  ConfigResourceItem,
  ConfigResourceDir,
  ConfigResourceKind,
  ConfigResources,
  ConfigSnapshot,
  ConfigWriteResult,
  ConfigScope,
  ConfigSource,
  ConfigSchemaField,
  ConfigRevealTarget,
  SystemFileName,
  SystemAgentsScope,
  SystemAgentsFile,
  SystemFileInfo,
  SystemFilesSnapshot,
  RuntimeTool,
  RuntimeMcpReach,
  RuntimeMcpServer,
  RuntimeInfo,
} from '../../../bridge/contract.js';

export interface JournalEntry {
  seq: number;
  record: any;
}

export interface BridgeStatus {
  running: boolean;
  pid?: number | null;
  node?: string | null;
  script?: string | null;
  error?: string | null;
  restarts: number;
}

export interface SessionSummary {
  id: string;
  path: string;
  cwd: string;
  name: string | null;
  created: string | null;
  modified: string | null;
  messageCount: number;
  preview: string;
}

export interface EnvReport {
  platform: string;
  node: string | null;
  nodeVersion: string | null;
  pi: string | null;
  script: string | null;
  scriptOk: boolean;
  home: string | null;
}

export interface LogLine {
  level: string;
  message: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  images: boolean;
  reasoning: boolean;
}

export interface CommandSourceInfo {
  path: string;
  source: string;
  scope: string;
  origin: string;
}

export interface CommandInfo {
  name: string;
  description: string;
  source: string;
  sourceInfo?: CommandSourceInfo | null;
}

export interface SessionInfo {
  sessionId: string | null;
  sessionFile: string | null;
  sessionName: string | null;
  messageCount: number;
  pendingMessageCount: number;
  autoCompaction: boolean;
  steeringMode: string;
  followUpMode: string;
  streaming: boolean;
  compacting: boolean;
}

// get_session_stats 的字段；context 为 null 表示 pi 此刻无法估算上下文占用
export interface SessionStats {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
  context: { tokens: number | null; contextWindow: number; percent: number | null } | null;
  messages: { user: number; assistant: number; total: number };
  toolCalls: number;
  toolResults: number;
}

export interface MetaInfo {
  model: ModelInfo | null;
  thinkingLevel: string;
  models: ModelInfo[];
  thinkingLevels: string[];
  commands: CommandInfo[];
  // 工具与 MCP 来自会话记录的系统消息；会话尚未落盘时为 null
  runtime?: RuntimeInfo | null;
  session?: SessionInfo;
  stats?: SessionStats | null;
}

// 桥接记录的 pi 子进程启动实况：参数、工作目录、起止时间
export interface StartupInfo {
  args: string[];
  cwd: string | null;
  startedAt: number;
  readyAt: number;
  durationMs: number;
  resumed: boolean;
}

// 桥接自行发起的 pi 版本检查结果（与 TUI 同源接口，非 RPC）
export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  checkedAt: number;
  error: string | null;
}

// 上下文快照：活跃分支的 system 段落与消息，editable 由协议约束决定
export interface ContextSection {
  name: string;
  text: string;
  length: number;
}

export interface ContextCompaction {
  entryId: string;
  timestamp: string | null;
  tokensBefore: number | null;
  firstKeptEntryId: string | null;
  summary: string;
}

export interface ContextBlock {
  index: number;
  type: string;
  text: string;
  editable: boolean;
  reason: string | null;
}

export interface ContextMessage {
  entryId: string;
  index: number;
  role: string;
  timestamp: string | null;
  text: string;
  editable: boolean;
  reason: string | null;
  tools: string[];
  compacted: boolean;
  blocks: ContextBlock[];
  groupEntryIds?: string[];
}

export interface ContextSnapshot {
  sessionFile: string;
  sessionId: string;
  cwd: string | null;
  leafId: string | null;
  compaction: ContextCompaction | null;
  system: { sections: ContextSection[]; forcedContent: string | null };
  messages: ContextMessage[];
}

export interface ContextMessageEdit {
  text?: string;
  remove?: boolean;
  blocks?: Record<string, string>;
}

export interface ContextEdits {
  sections?: Record<string, string>;
  messages?: Record<string, ContextMessageEdit>;
  prune?: boolean;
}

export interface ContextApplyResult {
  path: string;
  sessionId: string;
  entryCount: number;
  applied: Array<{ kind: string; entryId?: string; names?: string[]; remove?: boolean; removed?: number }>;
  skipped: Array<{ entryId: string; reason: string }>;
  sessionFile?: string | null;
}

export interface FileHit {
  path: string;
  name: string;
  dir: string;
}export type PromptBehavior = 'steer' | 'followUp';

export type PromptResult = { disposition: string; settled: boolean };

// pi 的 ImageContent：base64 不带 data: 前缀
export interface ImagePayload {
  type: 'image';
  data: string;
  mimeType: string;
}

interface Handlers {
  onRecord: (entry: JournalEntry) => void;
  onLog: (line: LogLine) => void;
  onStatus: (status: BridgeStatus) => void;
}

type Waiter = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: number;
  method: string;
  mutating: boolean;
};

// 请求错误：code 用于区分「桥接中断且写类方法结果未知」与普通失败
export class BridgeRequestError extends Error {
  readonly code: string;
  readonly method: string;

  constructor(code: string, message: string, method: string) {
    super(message);
    this.name = 'BridgeRequestError';
    this.code = code;
    this.method = method;
  }
}

export const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof BridgeRequestError && error.code === 'OUTCOME_UNKNOWN';

const MUTATING = new Set<string>(MUTATING_METHODS);

export class BridgeClient {
  #pending = new Map<string, Waiter>();
  #seq = 0;
  #counter = 0;
  #epoch = 0;
  #pid: number | null = null;
  #handlers: Handlers | null = null;
  #unlisten: Array<() => void> = [];
  // 回放未到齐前先攒实时记录，否则实时帧抬高 seq 后，中间段会被当成重复丢掉
  #liveBuffer: JournalEntry[] | null = [];

  async connect(handlers: Handlers): Promise<void> {
    this.#handlers = handlers;
    this.#liveBuffer = [];
    this.#unlisten.push(await listen<JournalEntry>('bridge://record', (event) => this.#accept(event.payload)));
    this.#unlisten.push(await listen<LogLine>('bridge://log', (event) => handlers.onLog(event.payload)));
    this.#unlisten.push(
      await listen<BridgeStatus>('bridge://status', (event) => {
        this.#noteStatus(event.payload);
        handlers.onStatus(event.payload);
      }),
    );

    const backlog = await invoke<JournalEntry[]>('bridge_records', { since: 0 });
    const buffered = this.#liveBuffer ?? [];
    this.#liveBuffer = null;
    const merged = [...backlog, ...buffered].sort((a, b) => a.seq - b.seq);
    for (const entry of merged) this.#accept(entry);

    const status = await invoke<BridgeStatus>('bridge_status');
    this.#noteStatus(status);
    handlers.onStatus(status);
  }

  disconnect(): void {
    for (const off of this.#unlisten) off();
    this.#unlisten = [];
    this.#liveBuffer = null;
  }

  #noteStatus(status: BridgeStatus): void {
    if (!status.running) {
      this.#notePid(null);
      return;
    }
    if (typeof status.pid === 'number') this.#notePid(status.pid);
  }

  // 桥接进程身份变化（退出、重启）时递增 epoch，并把挂起请求按方法类别收尾
  #notePid(pid: number | null): void {
    if (pid === this.#pid) return;
    this.#pid = pid;
    this.#epoch += 1;
    this.#failPending();
  }

  #failPending(): void {
    const waiters = [...this.#pending.values()];
    this.#pending.clear();
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      if (waiter.mutating) {
        waiter.reject(
          new BridgeRequestError(
            'OUTCOME_UNKNOWN',
            `桥接已中断，${waiter.method} 的结果未知，请核实后再重试`,
            waiter.method,
          ),
        );
      } else {
        waiter.reject(
          new BridgeRequestError('BRIDGE_LOST', `桥接已中断，${waiter.method} 未完成`, waiter.method),
        );
      }
    }
  }

  #accept(entry: JournalEntry): void {
    if (!entry) return;
    if (this.#liveBuffer) {
      this.#liveBuffer.push(entry);
      return;
    }
    if (entry.seq <= this.#seq) return;
    this.#seq = entry.seq;

    const record = entry.record;
    if (record?.type === 'ready' && typeof record.pid === 'number') this.#notePid(record.pid);
    if (record?.type === 'response') {
      const waiter = this.#pending.get(record.id);
      if (waiter) {
        this.#pending.delete(record.id);
        clearTimeout(waiter.timer);
        if (record.ok) waiter.resolve(record.result);
        else {
          waiter.reject(
            new BridgeRequestError(
              record.error?.code ?? 'UNKNOWN',
              record.error?.message ?? '',
              waiter.method,
            ),
          );
        }
      }
      return;
    }
    this.#handlers?.onRecord(entry);
  }

  request<T>(method: string, params: unknown, timeoutMs = 180000): Promise<T> {
    const id = `w${(this.#counter += 1)}`;
    const mutating = MUTATING.has(method);
    const promise = new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.#pending.delete(id);
        if (mutating) {
          reject(
            new BridgeRequestError(
              'OUTCOME_UNKNOWN',
              `${method} 超时，执行结果未知，请核实后再重试`,
              method,
            ),
          );
        } else {
          reject(new BridgeRequestError('TIMEOUT', `${method} 超时`, method));
        }
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolve as (value: any) => void, reject, timer, method, mutating });
    });

    invoke('bridge_send', { request: { id, method, params } }).catch((error: unknown) => {
      const waiter = this.#pending.get(id);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.#pending.delete(id);
      waiter.reject(new BridgeRequestError('BRIDGE_LOST', String(error), method));
    });

    return promise;
  }

  static env(): Promise<EnvReport> {
    return invoke<EnvReport>('env_check');
  }

  static start(): Promise<BridgeStatus> {
    return invoke<BridgeStatus>('bridge_start');
  }
}
