import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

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

export interface ContextMessage {
  entryId: string;
  index: number;
  role: string;
  timestamp: string | null;
  text: string;
  editable: boolean;
  reason: string | null;
  tools: string[];
}

export interface ContextSnapshot {
  sessionFile: string;
  sessionId: string;
  cwd: string | null;
  leafId: string | null;
  system: { sections: ContextSection[]; forcedContent: string | null };
  messages: ContextMessage[];
}

export interface ContextEdits {
  sections?: Record<string, string>;
  messages?: Record<string, string>;
}

export interface ContextApplyResult {
  path: string;
  sessionId: string;
  entryCount: number;
  applied: Array<{ kind: string; entryId?: string; names?: string[]; remove?: boolean }>;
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

// 单个配置文件的状态；text/doc 为解析后的原文与对象，error 非空表示磁盘上的 JSON 已损坏
export interface ConfigFileInfo {
  path: string;
  exists: boolean;
  sha256: string | null;
  size: number;
  mtimeMs: number;
  indentation: string;
  error: string | null;
  text: string | null;
  doc: Record<string, any> | null;
}

// mcp.json 可能含明文令牌，桥接只回结构与服务器名
export interface McpFileInfo {
  path: string;
  exists: boolean;
  sha256: string | null;
  error: string | null;
  servers: string[];
}

export interface ConfigResourceItem {
  name: string;
  kind: 'file' | 'dir';
  path: string;
  size: number;
  mtimeMs: number;
}

export interface ConfigResourceDir {
  path: string;
  scope: ConfigScope;
  exists: boolean;
  error: string | null;
  items: ConfigResourceItem[];
}

export type ConfigResourceKind = 'extensions' | 'skills' | 'prompts';

export type ConfigResources = Record<
  ConfigResourceKind,
  { global: ConfigResourceDir; project: ConfigResourceDir | null }
>;

export interface ConfigSnapshot {
  agentDir: string;
  guiDir: string;
  cwd: string | null;
  piVersion: string;
  settings: {
    global: ConfigFileInfo;
    project: ConfigFileInfo | null;
    effective: Record<string, any>;
  };
  mcp: { global: McpFileInfo; project: McpFileInfo | null };
  schemaKeys: string[];
  defaults: Record<string, any>;
  resources: ConfigResources;
}

export interface ConfigWriteResult {
  ok: boolean;
  path: string;
  sha256: string;
  backup: string | null;
}

export type ConfigScope = 'global' | 'project';

interface Handlers {
  onRecord: (entry: JournalEntry) => void;
  onLog: (line: LogLine) => void;
  onStatus: (status: BridgeStatus) => void;
}

type Waiter = { resolve: (value: any) => void; reject: (error: Error) => void; timer: number };

export class BridgeClient {
  #pending = new Map<string, Waiter>();
  #seq = 0;
  #counter = 0;
  #handlers: Handlers | null = null;
  #unlisten: Array<() => void> = [];
  // 回放未到齐前先攒实时记录，否则实时帧抬高 seq 后，中间段会被当成重复丢掉
  #liveBuffer: JournalEntry[] | null = [];

  async connect(handlers: Handlers): Promise<void> {
    this.#handlers = handlers;
    this.#liveBuffer = [];
    this.#unlisten.push(await listen<JournalEntry>('bridge://record', (event) => this.#accept(event.payload)));
    this.#unlisten.push(await listen<LogLine>('bridge://log', (event) => handlers.onLog(event.payload)));
    this.#unlisten.push(await listen<BridgeStatus>('bridge://status', (event) => handlers.onStatus(event.payload)));

    const backlog = await invoke<JournalEntry[]>('bridge_records', { since: 0 });
    const buffered = this.#liveBuffer ?? [];
    this.#liveBuffer = null;
    const merged = [...backlog, ...buffered].sort((a, b) => a.seq - b.seq);
    for (const entry of merged) this.#accept(entry);

    handlers.onStatus(await invoke<BridgeStatus>('bridge_status'));
  }

  disconnect(): void {
    for (const off of this.#unlisten) off();
    this.#unlisten = [];
    this.#liveBuffer = null;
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
    if (record?.type === 'response') {
      const waiter = this.#pending.get(record.id);
      if (waiter) {
        this.#pending.delete(record.id);
        clearTimeout(waiter.timer);
        if (record.ok) waiter.resolve(record.result);
        else waiter.reject(new Error(`${record.error?.code ?? 'UNKNOWN'}: ${record.error?.message ?? ''}`));
      }
      return;
    }
    this.#handlers?.onRecord(entry);
  }

  request<T>(method: string, params: unknown, timeoutMs = 180000): Promise<T> {
    const id = `w${(this.#counter += 1)}`;
    const promise = new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolve as (value: any) => void, reject, timer });
    });

    invoke('bridge_send', { request: { id, method, params } }).catch((error: unknown) => {
      const waiter = this.#pending.get(id);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.#pending.delete(id);
      waiter.reject(new Error(String(error)));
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
