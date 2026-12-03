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

export interface CommandInfo {
  name: string;
  description: string;
  source: string;
}

export interface MetaInfo {
  model: ModelInfo | null;
  thinkingLevel: string;
  models: ModelInfo[];
  thinkingLevels: string[];
  commands: CommandInfo[];
}

export interface FileHit {
  path: string;
  name: string;
  dir: string;
}

export type PromptBehavior = 'steer' | 'followUp';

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
