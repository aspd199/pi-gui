import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Composer, type ComposerHandle } from './components/Composer.tsx';
import { Conversation } from './components/Conversation.tsx';
import { FileRefContext, type FileRefActions } from './components/FileRefMenu.tsx';
import { ExtUi, type UiResponse } from './components/ExtUi.tsx';
import { Header } from './components/Header.tsx';
import { IconButton } from './components/IconButton.tsx';
import { Picker, type PickItem } from './components/Picker.tsx';
import { SessionList, type Project } from './components/SessionList.tsx';
import { SettingsDialog } from './components/settings/index.tsx';
import { SidePanel, type SidePanelItem } from './components/SidePanel.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { SessionPanel, type ExtensionIssue } from './components/panels/SessionPanel.tsx';
import { StartupPanel } from './components/panels/StartupPanel.tsx';
import { ContextPanel } from './components/panels/ContextPanel.tsx';
import { ContextEdit, PanelLeft, PanelLeftClose, Rocket, Session } from './components/icons.tsx';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getVersion } from '@tauri-apps/api/app';
import {
  BridgeClient,
  Method,
  isOutcomeUnknown,
  type BashResult,
  type BashRun,
  type BridgeStatus,
  type ContextApplyResult,
  type ContextEdits,
  type ContextSnapshot,
  type DirEntry,
  type EnvReport,
  type FileHit,
  type FileRefInfo,
  type ImagePayload,
  type LogLine,
  type MetaInfo,
  type PromptBehavior,
  type PromptResult,
  type SessionSummary,
  type StartupInfo,
  type UpdateInfo,
} from './lib/ipc.ts';
import { initialState, isBashRunning, reducer, type Block, type PromptQueue } from './state/store.ts';
import {
  BUILTIN_COMMANDS,
  isRuntimeCommandAllowed,
  parseBashInput,
  parseBuiltin,
  type ParsedBuiltin,
} from './lib/commands.ts';
import { flattenTree, type TreeNode } from './lib/session-tree.ts';
import { useFocusTrap } from './lib/use-focus-trap.ts';

interface Current {
  key: string;
  id: string | null;
  draftFrom?: string;
  title: string;
  cwd?: string;
}

const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 560;
const SIDE_MIN = 260;
const SIDE_MAX = 640;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function formatRetryDelay(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} 毫秒`;
  return `${Math.round(ms / 100) / 10} 秒`;
}

function formatWhen(iso: string | null): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 86400000) return `${Math.floor(diff / 86400000)} 天前`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function readProjects(): Project[] {
  try {
    const raw = JSON.parse(localStorage.getItem('ui.projects') ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item) => item as { cwd?: unknown; addedAt?: unknown })
      .filter((item) => typeof item.cwd === 'string')
      .map((item) => ({ cwd: item.cwd as string, addedAt: Number(item.addedAt) || 0 }));
  } catch {
    // 本地值损坏时从已有会话的目录重建
    return [];
  }
}

export default function App() {
  const clientRef = useRef<BridgeClient | null>(null);
  if (!clientRef.current) clientRef.current = new BridgeClient();
  const client = clientRef.current;

  const [state, dispatch] = useReducer(reducer, initialState);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [runningSessions, setRunningSessions] = useState<Set<string>>(() => new Set());
  const [projects, setProjects] = useState<Project[]>(readProjects);
  const [loading, setLoading] = useState(false);
  const [bridge, setBridge] = useState<BridgeStatus | null>(null);
  const [env, setEnv] = useState<EnvReport | null>(null);
  const [piVersion, setPiVersion] = useState<string | null>(null);
  const [current, setCurrent] = useState<Current | null>(null);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [olderCursor, setOlderCursor] = useState<number | undefined>(undefined);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [query, setQuery] = useState('');
  const [meta, setMeta] = useState<MetaInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [resizing, setResizing] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem('ui.sidebar-width'));
    return Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX ? saved : 280;
  });
  const [sideOpen, setSideOpen] = useState(() => localStorage.getItem('ui.side-panel-open') !== '0');
  const [sideWidth, setSideWidth] = useState(() => {
    const saved = Number(localStorage.getItem('ui.side-panel-width'));
    return Number.isFinite(saved) && saved >= SIDE_MIN && saved <= SIDE_MAX ? saved : 320;
  });
  const [sidePanel, setSidePanel] = useState(() => localStorage.getItem('ui.side-panel') ?? 'startup');
  const [sideResizing, setSideResizing] = useState(false);
  const [piShim, setPiShim] = useState<string | null>(null);
  const [guiVersion, setGuiVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [startup, setStartup] = useState<StartupInfo | null>(null);
  const [issues, setIssues] = useState<ExtensionIssue[]>([]);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [context, setContext] = useState<ContextSnapshot | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const composerRef = useRef<ComposerHandle>(null);
  const fileRefInfoCache = useRef(new Map<string, { expires: number; value: FileRefInfo | null }>());
  const fileRefImageCache = useRef(new Map<string, Promise<string | null>>());

  // 运行中的会话列表由桥接 LIST 决定，切换会话不影响后台运行标记
  const refreshRunning = useCallback(async () => {
    try {
      const result = await client.request<{
        sessions: { key: string; sessionId: string | null; state: string }[];
      }>(Method.LIST, {}, 15000);
      const next = new Set<string>();
      for (const item of result.sessions) {
        if (item.state !== 'streaming') continue;
        next.add(item.key);
        if (item.sessionId) next.add(item.sessionId);
      }
      setRunningSessions(next);
    } catch {
      // 桥接重启中：连接状态与后续事件会重新同步
    }
  }, [client]);

  // 运行状态变更事件可能成批到达（重连回放），合并成一次 LIST 查询
  const runningTimer = useRef<number | null>(null);
  const scheduleRunning = useCallback(() => {
    if (runningTimer.current !== null) return;
    runningTimer.current = window.setTimeout(() => {
      runningTimer.current = null;
      void refreshRunning();
    }, 120);
  }, [refreshRunning]);

  useEffect(
    () => () => {
      if (runningTimer.current !== null) window.clearTimeout(runningTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!bridge?.running) {
      setRunningSessions(new Set());
      return;
    }
    void refreshRunning();
  }, [bridge?.running, refreshRunning]);

  const currentKey = useRef<string | null>(null);
  const openSeq = useRef(0);
  const issueSeq = useRef(0);
  const sessionKey = current?.key ?? null;
  const currentRunning =
    sessionKey !== null &&
    (runningSessions.has(sessionKey) || (current?.id != null && runningSessions.has(current.id)));
  const bashRunning = isBashRunning(state.messages);

  // 左侧标记说在跑、输入框却已收尾时以桥接状态为准回正，避免两处长时间不一致
  useEffect(() => {
    if (sessionKey === null || readyKey !== sessionKey || state.streaming || !currentRunning) return;
    const key = sessionKey;
    void client
      .request<{ state?: string; queue?: PromptQueue }>(Method.STATE, { key }, 15000)
      .then((info) => {
        if (currentKey.current !== key) return;
        if (info.state === 'streaming') {
          dispatch({ type: 'resume_streaming', queue: info.queue });
        } else {
          void refreshRunning();
        }
      })
      .catch(() => undefined);
  }, [client, currentKey, currentRunning, readyKey, refreshRunning, sessionKey, state.streaming]);
  // 桥接换代会发生在 onRecord 的闭包里，那里读不到最新 state，只能靠 ref 传
  const streamingRef = useRef(false);
  const notifyRef = useRef<(message: string) => void>(() => {});
  const listed = current?.id ? sessions.find((session) => session.id === current.id) : undefined;
  const title = listed?.name || listed?.preview || current?.title || 'Pi GUI';

  useEffect(() => {
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [title]);

  // 应用版本由 Tauri 从 tauri.conf.json 读，构建时与 package.json 同步
  useEffect(() => {
    void getVersion()
      .then((version) => setGuiVersion(version))
      .catch(() => setGuiVersion(null));
  }, []);

  // 需要回答的对话框优先于只读通知，避免通知挡住正在等待的交互
  const extUiRequest =
    state.pendingUi.find((item) => item.method !== 'notice') ?? state.pendingUi[0] ?? null;

  useEffect(() => {
    localStorage.setItem('ui.sidebar-width', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem('ui.projects', JSON.stringify(projects));
  }, [projects]);

  useEffect(() => {
    localStorage.setItem('ui.side-panel-open', sideOpen ? '1' : '0');
    localStorage.setItem('ui.side-panel-width', String(sideWidth));
    localStorage.setItem('ui.side-panel', sidePanel);
  }, [sideOpen, sideWidth, sidePanel]);

  useEffect(() => {
    streamingRef.current = state.streaming;
  }, [state.streaming]);

  useEffect(() => {
    let alive = true;

    void client
      .connect({
        onRecord: (entry) => {
          const record = entry.record;
          if (record?.type === 'ready') {
            setPiVersion(record.pi?.version ?? null);
            setPiShim(record.pi?.shim ?? null);
            // 新桥接不可能在跑上一轮，本地却挂着 streaming：旧桥接没了，且新桥接不会为它推 settled
            if (streamingRef.current) {
              dispatch({ type: 'interrupt_run' });
              notifyRef.current('连接已重建，上一轮回复已中断；发一条消息即可恢复当前会话');
            }
            // 新桥接内存里没有这些会话，排队中的引导 / 后续消息也一并作废
            dispatch({ type: 'event', event: { kind: 'queue', steering: [], followUp: [] } });
            dispatch({
              type: 'event',
              event: { kind: 'bash_end', cancelled: true, error: '连接已重建，bash 命令已中断' },
            });
          }
          if (record?.type === 'fatal') dispatch({ type: 'error', message: record.error?.message ?? '桥接初始化失败' });
          const sessionKey = record?.type === 'event' ? record.sessionKey : null;
          const kind = record?.type === 'event' ? record.event?.kind : null;
          if (kind === 'run_start' || kind === 'settled' || kind === 'crashed' || kind === 'stopped') {
            scheduleRunning();
          }
          if (record?.type === 'event' && sessionKey === currentKey.current) {
            if (record.event?.kind === 'extension_error') {
              issueSeq.current += 1;
              const issue: ExtensionIssue = {
                seq: issueSeq.current,
                at: Date.now(),
                extensionPath: record.event.extensionPath ?? null,
                hook: record.event.hook ?? null,
                error: String(record.event.error ?? ''),
              };
              setIssues((prev) => [...prev.slice(-49), issue]);
            }
            dispatch({ type: 'event', event: record.event });
          }
        },
        onLog: (line) => setLogs((prev) => [...prev.slice(-199), line]),
        onStatus: (status) => setBridge(status),
      })
      .then(() => BridgeClient.env())
      .then((report) => {
        if (!alive) return;
        setEnv(report);
        // 版本检查是桥接自己的出站请求，失败只影响这一格，不升级成桥接错误
        return client
          .request<UpdateInfo>(Method.UPDATE_CHECK, {}, 20000)
          .then((info) => {
            if (alive) setUpdate(info);
          })
          .catch(() => undefined);
      })
      .catch((error: unknown) => alive && dispatch({ type: 'error', message: messageOf(error) }));

    return () => {
      alive = false;
      client.disconnect();
    };
  }, [client, scheduleRunning]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await client.request<{ sessions: SessionSummary[] }>(Method.SESSIONS, {}, 30000);
      setSessions(result.sessions);
    } catch (error) {
      dispatch({ type: 'error', message: messageOf(error) });
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (bridge?.running) void refresh();
  }, [bridge?.running, refresh]);

  // 会话面板与上下文面板都只在两处重取：切到该面板或切换会话、每轮回复结束（流式期间取也是旧值）
  const refreshMeta = useCallback(async () => {
    const key = currentKey.current;
    if (!key) return;
    try {
      const info = await client.request<MetaInfo>(Method.META, { key }, 60000);
      if (currentKey.current === key) setMeta(info);
    } catch {
      // 会话已关闭或桥接重建：保留旧快照即可
    }
  }, [client]);

  // 上下文按需读取：只有切到该面板才拉，避免每次开关侧栏都读一遍会话文件
  const refreshContext = useCallback(async () => {
    const key = currentKey.current;
    if (!key) {
      setContext(null);
      setContextError(null);
      return;
    }
    setContextLoading(true);
    setContextError(null);
    try {
      const snapshot = await client.request<ContextSnapshot>(Method.CONTEXT_READ, { key }, 60000);
      if (currentKey.current === key) setContext(snapshot);
    } catch (error) {
      if (currentKey.current === key) setContextError(messageOf(error));
    } finally {
      setContextLoading(false);
    }
  }, [client]);

  const wasStreaming = useRef(false);
  useEffect(() => {
    const previous = wasStreaming.current;
    wasStreaming.current = state.streaming;
    if (!previous || state.streaming || !sessionKey || readyKey !== sessionKey) return;
    void refreshMeta();
    if (sidePanel === 'context') void refreshContext();
  }, [state.streaming, sidePanel, sessionKey, readyKey, refreshMeta, refreshContext]);

  // OPEN 完成前会话尚未就绪，META / CONTEXT_READ 会打空；等 readyKey 对齐后再按面板读取
  useEffect(() => {
    if (!sessionKey || readyKey !== sessionKey) return;
    if (sidePanel === 'session') void refreshMeta();
    else if (sidePanel === 'context') void refreshContext();
  }, [sidePanel, sessionKey, readyKey, refreshMeta, refreshContext]);

  const open = useCallback(
    async (target?: SessionSummary, cwd?: string) => {
      const dir = target?.cwd ?? cwd;
      const requestedKey = target?.id ?? `new-${Date.now()}`;
      let key = requestedKey;
      const seq = openSeq.current + 1;
      openSeq.current = seq;
      currentKey.current = requestedKey;
      setCurrent({
        key: requestedKey,
        id: target?.id ?? null,
        title: target?.name || target?.preview || '新会话',
        cwd: dir,
      });
      setCurrentPath(target?.path ?? null);
      setReadyKey(null);
      setMeta(null);
      setStartup(null);
      setIssues([]);
      setOpening(Boolean(target));
      setOlderCursor(undefined);
      setHasOlder(false);
      setLoadingOlder(false);
      dispatch({ type: 'reset' });

      const stale = () => currentKey.current !== key || openSeq.current !== seq;
      const options: Record<string, unknown> = {};
      if (target) {
        options.sessionId = target.id;
        options.cwd = target.cwd;
      } else if (dir) {
        options.cwd = dir;
      }
      // 切回正在执行 bash 的会话时恢复该命令项；等历史 hydrate 之后再补，避免被历史消息覆盖
      let openedBash: BashRun | null = null;
      const resumeBash = () => {
        if (!openedBash) return;
        dispatch({
          type: 'event',
          event: {
            kind: 'bash_start',
            command: openedBash.command,
            excludeFromContext: openedBash.excludeFromContext,
            output: openedBash.output,
          },
        });
      };
      const openPromise = client
        .request<{
          key?: string;
          sessionId: string | null;
          state?: string;
          queue?: { steering?: string[]; followUp?: string[] };
          bash?: BashRun | null;
          startup?: StartupInfo | null;
        }>(Method.OPEN, { key, options }, 90000)
        .then((opened) => {
          if (stale()) return;
          // 桥接可能按 sessionId 复用另一个 key 下的会话，后续请求与事件都要认它返回的 key
          const actualKey = opened.key ?? key;
          if (actualKey !== key) {
            key = actualKey;
            currentKey.current = actualKey;
          }
          openedBash = opened.bash ?? null;
          setStartup(opened.startup ?? null);
          setCurrent((value) => {
            if (!value || (value.key !== requestedKey && value.key !== actualKey)) return value;
            return {
              ...value,
              key: actualKey,
              ...(opened.sessionId ? { id: opened.sessionId } : {}),
              ...(opened.sessionId && !value.id ? { draftFrom: requestedKey } : {}),
            };
          });
          if (opened.state === 'streaming') {
            dispatch({
              type: 'resume_streaming',
              queue: {
                steering: opened.queue?.steering ?? [],
                followUp: opened.queue?.followUp ?? [],
              },
            });
          }
          setReadyKey(actualKey);
        })
        .catch((error: unknown) => {
          if (!stale()) dispatch({ type: 'error', message: messageOf(error) });
        });

      if (target?.path) {
        try {
          const history = await client.request<{ messages: unknown[]; before: number; hasMore: boolean }>(
            Method.HISTORY,
            { path: target.path, limit: 60 },
            30000,
          );
          if (stale()) return;
          dispatch({ type: 'hydrate', messages: history.messages });
          setOlderCursor(history.before);
          setHasOlder(history.hasMore);
          await openPromise;
          if (stale()) return;
          resumeBash();
        } catch (error) {
          if (!stale()) dispatch({ type: 'error', message: messageOf(error) });
        } finally {
          if (!stale()) setOpening(false);
        }
      } else {
        try {
          await openPromise;
          if (!stale()) resumeBash();
        } finally {
          if (!stale()) setOpening(false);
        }
      }

      void openPromise.then(() => {
        if (stale()) return;
        return client
          .request<MetaInfo>(Method.META, { key }, 60000)
          .then((info) => {
            if (!stale()) setMeta(info);
          })
          .catch(() => {
            if (!stale()) setMeta(null);
          });
      });
    },
    [client],
  );

  const loadOlder = useCallback(async () => {
    const file = currentPath;
    if (!file || olderCursor === undefined || loadingOlder) return;
    const key = currentKey.current;
    const seq = openSeq.current;
    setLoadingOlder(true);
    try {
      const result = await client.request<{ messages: unknown[]; before: number; hasMore: boolean }>(
        Method.HISTORY,
        { path: file, before: olderCursor, limit: 60 },
        30000,
      );
      if (currentKey.current !== key || openSeq.current !== seq) return;
      dispatch({ type: 'prepend', messages: result.messages });
      setOlderCursor(result.before);
      setHasOlder(result.hasMore);
    } catch (error) {
      if (currentKey.current === key && openSeq.current === seq) {
        dispatch({ type: 'error', message: messageOf(error) });
      }
    } finally {
      if (currentKey.current === key && openSeq.current === seq) setLoadingOlder(false);
    }
  }, [client, currentPath, olderCursor, loadingOlder]);

  const searchFiles = useCallback(
    async (text: string): Promise<FileHit[]> => {
      const cwd = current?.cwd;
      if (!cwd) return [];
      const result = await client.request<{ files: FileHit[] }>(
        Method.FILES,
        { cwd, query: text, limit: 40 },
        20000,
      );
      return result.files;
    },
    [client, current?.cwd],
  );

  const listDir = useCallback(
    async (root: string, dir?: string): Promise<DirEntry[]> => {
      const result = await client.request<{ entries: DirEntry[] }>(
        Method.FS_LIST,
        { root, dir },
        15000,
      );
      return result.entries;
    },
    [client],
  );

  const inspectFileRef = useCallback(
    async (root: string, target: string): Promise<FileRefInfo | null> => {
      const key = `${root}\0${target}`;
      const cached = fileRefInfoCache.current.get(key);
      if (cached && cached.expires > Date.now()) return cached.value;
      let value: FileRefInfo | null = null;
      try {
        const result = await client.request<{ file: FileRefInfo | null }>(
          Method.FS_INSPECT,
          { root, path: target },
          10000,
        );
        value = result.file ?? null;
      } catch {
        value = null;
      }
      fileRefInfoCache.current.set(key, {
        value,
        expires: Date.now() + (value ? 5000 : 2500),
      });
      if (fileRefInfoCache.current.size > 500) {
        const oldest = fileRefInfoCache.current.keys().next().value;
        if (oldest !== undefined) fileRefInfoCache.current.delete(oldest);
      }
      return value;
    },
    [client],
  );

  const readFileRefImage = useCallback(
    (root: string, target: string): Promise<string | null> => {
      const key = `${root}\0${target}`;
      const cached = fileRefImageCache.current.get(key);
      if (cached) return cached;
      const promise = client
        .request<{ dataUrl: string }>(Method.FS_IMAGE, { root, path: target }, 30000)
        .then((result) => result.dataUrl || null)
        .catch(() => {
          fileRefImageCache.current.delete(key);
          return null;
        });
      fileRefImageCache.current.set(key, promise);
      return promise;
    },
    [client],
  );

  const renameTreeEntry = useCallback(
    async (root: string, path: string, name: string): Promise<string> => {
      const result = await client.request<{ path: string }>(
        Method.FS_RENAME,
        { root, path, name },
        30000,
      );
      fileRefInfoCache.current.clear();
      fileRefImageCache.current.clear();
      return result.path;
    },
    [client],
  );

  const deleteTreeEntry = useCallback(
    async (root: string, path: string): Promise<void> => {
      await client.request(Method.FS_DELETE, { root, path }, 60000);
      fileRefInfoCache.current.clear();
      fileRefImageCache.current.clear();
    },
    [client],
  );

  const revealTreeEntry = useCallback(
    async (_root: string, path: string): Promise<void> => {
      await invoke('reveal_path', { path });
    },
    [],
  );

  const selectModel = useCallback(
    async (provider: string, id: string) => {
      if (!current) return;
      try {
        await client.request(Method.SET_MODEL, { key: current.key, provider, model: id }, 30000);
        const info = await client.request<MetaInfo>(Method.META, { key: current.key }, 60000);
        setMeta(info);
      } catch (error) {
        dispatch({ type: 'error', message: messageOf(error) });
      }
    },
    [client, current],
  );

  const selectThinking = useCallback(
    async (level: string) => {
      if (!current) return;
      setMeta((value) => (value ? { ...value, thinkingLevel: level } : value));
      try {
        await client.request(Method.SET_THINKING, { key: current.key, level }, 30000);
      } catch (error) {
        dispatch({ type: 'error', message: messageOf(error) });
      }
    },
    [client, current],
  );

  const notify = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice((value) => (value === message ? null : value)), 9000);
  }, []);
  notifyRef.current = notify;

  const openUrl = useCallback(
    async (url: string) => {
      try {
        await invoke('open_url', { url });
      } catch (error) {
        notify('打开链接失败：' + messageOf(error));
      }
    },
    [notify],
  );

  const fileRefActions = useMemo<FileRefActions>(
    () => ({
      cwd: current?.cwd ?? null,
      inspect: inspectFileRef,
      readImage: readFileRefImage,
      onInsertPath: (path) => composerRef.current?.insertPath(path),
      onRenameEntry: renameTreeEntry,
      onDeleteEntry: deleteTreeEntry,
      onRevealEntry: revealTreeEntry,
      onOpenUrl: openUrl,
      onNotice: notify,
    }),
    [
      current?.cwd,
      inspectFileRef,
      readFileRefImage,
      renameTreeEntry,
      deleteTreeEntry,
      revealTreeEntry,
      openUrl,
      notify,
    ],
  );

  // fork / clone 已把结果写进新会话文件：关掉旧进程再按 id 打开，避免两个 key 指向同一文件
  const adoptSession = useCallback(
    async (session: { id: string | null; path?: string | null }) => {
      if (!current) return;
      const cwd = current.cwd ?? null;
      try {
        await client.request(Method.CLOSE, { key: current.key }, 30000);
      } catch {
        // 关不掉不影响后面按文件重开
      }
      const known = session.id ? sessions.find((item) => item.id === session.id) : undefined;
      if (known) {
        await open(known);
      } else if (session.id && cwd) {
        // 带 path 才能让 open 走 HISTORY 载入消息，否则切到副本后对话与旧消息游标为空
        await open({ id: session.id, cwd, path: session.path ?? '' } as SessionSummary, cwd);
      } else if (cwd) {
        await open(undefined, cwd);
      }
      await refresh();
    },
    [client, current, open, refresh, sessions],
  );

  // 编辑只写副本：桥接造完副本并切过去之后，前端按新 sessionId 重新接管
  const applyContext = useCallback(
    async (edits: ContextEdits) => {
      if (!current) return;
      setContextBusy(true);
      try {
        const result = await client.request<ContextApplyResult>(
          Method.CONTEXT_APPLY,
          { key: current.key, edits },
          300000,
        );
        setContext(null);
        await adoptSession({ id: result.sessionId ?? null, path: result.path ?? result.sessionFile ?? null });
        const appliedCount = result.applied.filter((item) => item.kind !== 'prune').length;
        const pruned = result.applied.find((item) => item.kind === 'prune')?.removed ?? 0;
        const skipped = result.skipped?.length ?? 0;
        const parts: string[] = [];
        if (appliedCount > 0) parts.push(`${appliedCount} 处编辑生效`);
        if (pruned > 0) parts.push(`清理 ${pruned} 条已压缩条目`);
        if (skipped > 0) parts.push(`${skipped} 处跳过`);
        notify(`已切换到副本：${parts.join('，')}`);
      } catch (error) {
        dispatch({ type: 'error', message: messageOf(error) });
      } finally {
        setContextBusy(false);
      }
    },
    [client, current, adoptSession, notify],
  );

  // 不用 window.confirm：WebView 里脚本对话框行为不可靠，失败时会静默变成「什么都没发生」
  const askResolve = useRef<((ok: boolean) => void) | null>(null);
  const [askMessage, setAskMessage] = useState<string | null>(null);
  const askConfirm = useCallback(
    (message: string) =>
      new Promise<boolean>((resolve) => {
        askResolve.current = resolve;
        setAskMessage(message);
      }),
    [],
  );
  const settleAsk = useCallback((ok: boolean) => {
    const resolve = askResolve.current;
    askResolve.current = null;
    setAskMessage(null);
    resolve?.(ok);
  }, []);
  const confirmRef = useFocusTrap<HTMLDivElement>(Boolean(askMessage));

  // 列表选择器：/fork /resume /tree 共用，返回选中项 id，取消为 null
  const pickResolve = useRef<((id: string | null) => void) | null>(null);
  const [pickRequest, setPickRequest] = useState<{
    title: string;
    note?: string;
    items: PickItem[];
  } | null>(null);
  const askPick = useCallback(
    (title: string, items: PickItem[], note?: string) =>
      new Promise<string | null>((resolve) => {
        pickResolve.current = resolve;
        setPickRequest({ title, note, items });
      }),
    [],
  );
  const settlePick = useCallback((id: string | null) => {
    const resolve = pickResolve.current;
    pickResolve.current = null;
    setPickRequest(null);
    resolve?.(id);
  }, []);

  useEffect(() => {
    if (!askMessage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') settleAsk(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [askMessage, settleAsk]);

  const addProject = useCallback(async () => {
    try {
      const dir = await invoke<string | null>('pick_folder');
      if (!dir) return;
      setProjects((list) =>
        list.some((item) => item.cwd === dir) ? list : [...list, { cwd: dir, addedAt: Date.now() }],
      );
      notify('已添加项目，点项目名旁的 + 新建会话');
    } catch (error) {
      notify('新建项目失败：' + messageOf(error));
    }
  }, [notify]);

  const renameSession = useCallback(
    async (session: SessionSummary, name: string) => {
      try {
        await client.request(Method.RENAME_SESSION, { id: session.id, path: session.path, name }, 30000);
        setSessions((list) => list.map((item) => (item.id === session.id ? { ...item, name } : item)));
        setCurrent((value) => (value && value.id === session.id ? { ...value, title: name } : value));
      } catch (error) {
        notify('重命名失败：' + messageOf(error));
      }
    },
    [client, notify],
  );

  const removeSession = useCallback(
    async (session: SessionSummary) => {
      try {
        await client.request(Method.DELETE_SESSION, { id: session.id, path: session.path }, 30000);
        if (current?.id === session.id) {
          currentKey.current = null;
          setCurrent(null);
          setMeta(null);
          dispatch({ type: 'reset' });
        }
        await refresh();
        notify('已删除会话');
      } catch (error) {
        notify('删除会话失败：' + messageOf(error));
      }
    },
    [client, current?.id, notify, refresh],
  );

  const openSessionFolder = useCallback(
    async (session: SessionSummary) => {
      try {
        const dir = session.cwd || session.path.replace(/[\\/][^\\/]+$/, '');
        await invoke('open_folder', { path: dir });
      } catch (error) {
        notify('打开文件夹失败：' + messageOf(error));
      }
    },
    [notify],
  );

  // 扩展自己的通知（ctx.ui.notify）走同一条底部轻提示
  useEffect(() => {
    if (state.notice?.text) notify(state.notice.text);
  }, [state.notice, notify]);

  const respondUi = useCallback(
    async (id: string, response: UiResponse) => {
      if (!current) return;
      try {
        await client.request(Method.RESPOND_UI, { key: current.key, id, response }, 15000);
        dispatch({ type: 'ui_answer', id });
      } catch (error) {
        // 回应失败说明这一帧已经作废，先把对话框收掉，避免卡住无法操作
        dispatch({ type: 'ui_answer', id });
        notify('回应扩展交互失败：' + messageOf(error));
      }
    },
    [client, current, notify],
  );

  const runBuiltin = useCallback(
    async (builtin: ParsedBuiltin, key: string) => {
      switch (builtin.action) {
        case 'compact': {
          const ok = await askConfirm(
            '当前对话上下文会被总结压缩，模型之后只能看到摘要。原始消息保留在会话文件里，但不会再进入上下文。继续？',
          );
          if (!ok) return;
          notify('正在压缩上下文，可能需要一会儿…');
          const result = await client.request<{
            tokensBefore?: number;
            estimatedTokensAfter?: number;
          }>(Method.COMPACT, { key, instructions: builtin.arg || null }, 900000);
          const history = await client.request<{ messages: unknown[] }>(Method.MESSAGES, { key }, 60000);
          dispatch({ type: 'hydrate', messages: history.messages });
          // 压缩不经过流式结束事件，面板数据在这里补一次
          void refreshMeta();
          if (sidePanel === 'context') void refreshContext();
          notify(
            result?.tokensBefore
              ? `已压缩：约 ${result.tokensBefore} → ${result.estimatedTokensAfter ?? '?'} tokens`
              : '已压缩上下文',
          );
          return;
        }
        case 'model': {
          if (!builtin.arg.includes('/')) {
            const list = (meta?.models ?? []).map((item) => `${item.provider}/${item.id}`);
            notify(
              list.length
                ? `用法：/model provider/model。可用：${list.slice(0, 8).join('、')}${
                    list.length > 8 ? ` 等 ${list.length} 个` : ''
                  }`
                : '用法：/model provider/model，例如 /model anthropic/claude-sonnet-4-5',
            );
            return;
          }
          const at = builtin.arg.indexOf('/');
          await selectModel(builtin.arg.slice(0, at), builtin.arg.slice(at + 1));
          notify('已切换模型：' + builtin.arg);
          return;
        }
        case 'thinking': {
          const levels = meta?.thinkingLevels ?? [];
          if (!builtin.arg) {
            notify(levels.length ? '思考等级：' + levels.join(' / ') : '用法：/thinking <等级>');
            return;
          }
          if (levels.length > 0 && !levels.includes(builtin.arg)) {
            notify(`未知等级 ${builtin.arg}，可选：${levels.join(' / ')}`);
            return;
          }
          await selectThinking(builtin.arg);
          notify('思考等级：' + builtin.arg);
          return;
        }
        case 'name': {
          if (!builtin.arg) {
            notify('用法：/name 会话名称');
            return;
          }
          await client.request(Method.SET_NAME, { key, name: builtin.arg }, 30000);
          setCurrent((value) => (value && value.key === key ? { ...value, title: builtin.arg } : value));
          await refresh();
          notify('会话已改名为「' + builtin.arg + '」');
          return;
        }
        case 'new':
          if (!current?.cwd) {
            notify('当前没有项目，先从左侧新建项目');
            return;
          }
          await open(undefined, current.cwd);
          return;
        case 'copy': {
          const last = [...state.messages]
            .reverse()
            .find((message) => message.role === 'assistant');
          const text = last
            ? last.blocks
                .filter((block): block is Extract<Block, { kind: 'text' }> => block.kind === 'text')
                .map((block) => block.text)
                .join('\n')
                .trim()
            : '';
          if (!text) {
            notify('还没有可复制的助手回复');
            return;
          }
          await navigator.clipboard.writeText(text);
          notify('已复制最后一条助手回复');
          return;
        }
        case 'export': {
          const result = await client.request<{ path: string }>(Method.EXPORT, { key }, 180000);
          notify('已导出：' + result.path);
          return;
        }
        case 'stats': {
          const stats = await client.request<{
            userMessages?: number;
            assistantMessages?: number;
            toolCalls?: number;
            tokens?: { total?: number };
            cost?: number;
            contextUsage?: { tokens?: number | null; contextWindow?: number; percent?: number | null };
          }>(Method.STATS, { key }, 60000);
          const usage = stats.contextUsage;
          notify(
            [
              `${stats.userMessages ?? 0} 条提问 / ${stats.assistantMessages ?? 0} 条回复 / ${stats.toolCalls ?? 0} 次工具调用`,
              stats.tokens?.total ? `累计 ${stats.tokens.total.toLocaleString()} tokens` : null,
              usage
                ? `上下文 ${usage.percent ?? '?'}%（${usage.tokens ?? '?'} / ${usage.contextWindow ?? '?'}）`
                : null,
              typeof stats.cost === 'number' ? `花费 $${stats.cost.toFixed(4)}` : null,
            ]
              .filter(Boolean)
              .join(' · '),
          );
          return;
        }
        case 'fork': {
          const list = await client.request<{ messages: { entryId: string; text: string }[] }>(
            Method.FORK_MESSAGES,
            { key },
            60000,
          );
          const pool = (list.messages ?? []).filter((item) => item.text?.trim());
          if (pool.length === 0) {
            notify('这段会话还没有可以分叉的提问');
            return;
          }
          const items: PickItem[] = [...pool].reverse().map((item) => ({
            id: item.entryId,
            label: item.text.replace(/\s+/g, ' ').trim().slice(0, 90),
          }));
          const picked = await askPick('从哪条提问分叉？会新建一个会话', items, `${items.length} 条提问`);
          if (!picked) return;
          const forked = await client.request<{
            cancelled: boolean;
            sessionId?: string | null;
            sessionFile?: string | null;
          }>(Method.FORK, { key, entryId: picked }, 180000);
          if (forked.cancelled) {
            notify('分叉被 pi 取消');
            return;
          }
          await adoptSession({ id: forked.sessionId ?? null, path: forked.sessionFile ?? null });
          notify('已从该提问分叉出新会话');
          return;
        }
        case 'clone': {
          const ok = await askConfirm('会在当前位置复制一份新会话，原会话保留。继续？');
          if (!ok) return;
          const cloned = await client.request<{
            cancelled: boolean;
            sessionId?: string | null;
            sessionFile?: string | null;
          }>(Method.CLONE, { key }, 180000);
          if (cloned.cancelled) {
            notify('复制被 pi 取消');
            return;
          }
          await adoptSession({ id: cloned.sessionId ?? null, path: cloned.sessionFile ?? null });
          notify('已复制会话');
          return;
        }
        case 'resume': {
          const cwd = current?.cwd ?? null;
          const pool = sessions
            .filter((item) => item.id !== current?.id && (!cwd || item.cwd === cwd))
            .slice(0, 80);
          if (pool.length === 0) {
            notify(cwd ? '这个项目下还没有其它会话' : '还没有其它会话');
            return;
          }
          const items: PickItem[] = pool.map((item) => ({
            id: item.id,
            label: item.name || item.preview || '（空会话）',
            hint: formatWhen(item.modified),
          }));
          const picked = await askPick('切换到哪个会话', items, `${items.length} 个会话`);
          if (!picked) return;
          const target = sessions.find((item) => item.id === picked);
          if (target) await open(target);
          return;
        }
        case 'tree': {
          const result = await client.request<{ tree: TreeNode[]; leafId: string | null }>(
            Method.TREE,
            { key },
            60000,
          );
          const items: PickItem[] = flattenTree(result.tree, result.leafId);
          if (items.length === 0) {
            notify('会话树还是空的');
            return;
          }
          const picked = await askPick('会话树：选一条提问在此分叉（原会话保留）', items, '灰色节点不可选');
          if (!picked) return;
          const forked = await client.request<{
            cancelled: boolean;
            sessionId?: string | null;
            sessionFile?: string | null;
          }>(Method.FORK, { key, entryId: picked }, 180000);
          if (forked.cancelled) {
            notify('分叉被 pi 取消');
            return;
          }
          await adoptSession({ id: forked.sessionId ?? null, path: forked.sessionFile ?? null });
          notify('已回到该节点，并生成新分支');
          return;
        }
      }
    },
    [
      adoptSession,
      askConfirm,
      askPick,
      client,
      current,
      meta,
      notify,
      open,
      refresh,
      refreshContext,
      refreshMeta,
      selectModel,
      selectThinking,
      sessions,
      sidePanel,
      state.messages,
    ],
  );

  const send = useCallback(
    async (text: string, behavior?: PromptBehavior, images?: ImagePayload[]) => {
      if (!current) return;
      const bash = parseBashInput(text);
      if (bash) {
        if (bashRunning) {
          notify('bash 命令正在运行，先停止它再执行新的');
          return;
        }
        const key = current.key;
        try {
          await client.request<BashResult>(
            Method.BASH,
            {
              key,
              command: bash.command,
              options: {
                excludeFromContext: bash.excludeFromContext,
                ...(current.cwd ? { cwd: current.cwd } : {}),
                ...(current.id ? { sessionId: current.id } : {}),
              },
            },
            86400000,
          );
        } catch (error) {
          // 旧会话的命令结束后当前可能已切到别的会话，只允许收尾它自己的视图
          if (currentKey.current === key) {
            dispatch({
              type: 'error',
              message: isOutcomeUnknown(error)
                ? 'bash 命令结果未知，请先检查再重试'
                : messageOf(error),
            });
          }
        }
        return;
      }
      const builtin = parseBuiltin(text);
      if (builtin) {
        try {
          await runBuiltin(builtin, current.key);
        } catch (error) {
          notify('命令失败：' + messageOf(error));
        }
        return;
      }
      // 只认 /word 或 /word args，避免把 /usr/bin 这类路径误判成命令
      const slashName = /^\/([a-zA-Z][\w-]*)(?=\s|$)/.exec(text.trim())?.[1];
      if (slashName) {
        const runtimeCommands = meta?.commands ?? [];
        const runtime = runtimeCommands.find((command) => command.name === slashName);
        // 扩展命令在 RPC 下没有稳定的界面约定，跑了也多半只有一段文本
        if (runtime && !isRuntimeCommandAllowed(runtime.source)) {
          notify(`/${slashName} 是扩展命令，桌面端不执行，请在终端里用`);
          return;
        }
        // 未知命令发给模型只会得到一段无关回复，不如直接说清楚
        if (
          !runtime &&
          runtimeCommands.length > 0 &&
          !BUILTIN_COMMANDS.some((command) => command.name === slashName)
        ) {
          notify(`未知命令 /${slashName}，输入 / 查看桌面端可用的命令`);
          return;
        }
      }
      const key = current.key;
      try {
        await client.request<PromptResult>(
          Method.PROMPT,
          {
            key,
            message: text,
            options: {
              // 桥接重启或会话被回收后靠这两个字段接回原文件，否则 pi 会在宿主默认目录新建空会话
              ...(current.cwd ? { cwd: current.cwd } : {}),
              ...(current.id ? { sessionId: current.id } : {}),
              ...(behavior ? { behavior } : {}),
              ...(images && images.length > 0 ? { images } : {}),
            },
          },
          // 不设总时长上限：桥接侧走事件心跳，这里只兜底「永远没有响应」
          86400000,
        );
      } catch (error) {
        // 旧会话在后台结束时当前可能已切到别的会话，只允许收尾它自己的视图
        if (currentKey.current === key) {
          dispatch({
            type: 'error',
            message: isOutcomeUnknown(error)
              ? '消息可能已发出，请先检查会话再重试'
              : messageOf(error),
          });
          // 引导 / 排队失败时本轮可能仍在运行，先向桥接确认再决定是否收尾
          void client
            .request<{ state?: string }>(Method.STATE, { key }, 15000)
            .then((info) => {
              if (currentKey.current !== key) return;
              if (info.state === 'streaming') dispatch({ type: 'resume_streaming' });
              else dispatch({ type: 'interrupt_run' });
            })
            .catch(() => {
              if (currentKey.current === key) dispatch({ type: 'interrupt_run' });
            });
        }
      } finally {
        void refresh();
      }
    },
    [bashRunning, client, current, meta?.commands, notify, refresh, runBuiltin],
  );

  const promptHistory = useMemo(
    () =>
      state.messages
        .map((message) => {
          if (message.role === 'user') {
            return message.blocks
              .filter((block): block is Extract<Block, { kind: 'text' }> => block.kind === 'text')
              .map((block) => block.text)
              .join('\n')
              .trim();
          }
          if (message.role === 'bash') {
            const bash = message.blocks.find((block) => block.kind === 'bash');
            return bash && bash.kind === 'bash' ? `${bash.excludeFromContext ? '!!' : '!'}${bash.command}` : '';
          }
          return '';
        })
        .filter(Boolean),
    [state.messages],
  );

  const abort = useCallback(async () => {
    if (!current) return;
    const key = current.key;
    // 与 TUI 的 Esc 一致：生成中只中断本轮；没有生成时停止正在执行的 bash 命令
    if (!state.streaming && bashRunning) {
      try {
        const result = await client.request<{ aborted: boolean }>(Method.ABORT_BASH, { key }, 30000);
        if (currentKey.current !== key) return;
        if (!result?.aborted) {
          dispatch({
            type: 'event',
            event: { kind: 'bash_end', cancelled: true, error: '会话已断开，bash 命令已中断' },
          });
        }
      } catch (error) {
        if (currentKey.current === key) notify('停止 bash 命令失败：' + messageOf(error));
      }
      return;
    }
    try {
      const result = await client.request<{ aborted: boolean; reason?: string }>(
        Method.ABORT,
        { key },
        30000,
      );
      if (currentKey.current !== key) return;
      // 后端说没有这个会话，说明本来没在跑；正常中断不在这里收尾，交给随后的 agent_settled 打断回复
      if (!result?.aborted) {
        dispatch({ type: 'interrupt_run' });
        notify('会话已断开，这一轮已结束；发一条消息即可恢复当前会话');
      }
    } catch (error) {
      if (currentKey.current !== key) return;
      // 请求本身失败说明桥接没响应，这种情况下 settled 也不会到达
      dispatch({ type: 'interrupt_run' });
      dispatch({ type: 'error', message: messageOf(error) });
    }
  }, [bashRunning, client, current, notify, state.streaming]);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    handle.setPointerCapture(event.pointerId);
    setResizing(true);

    const onMove = (move: PointerEvent) => {
      const next = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startWidth + move.clientX - startX));
      setSidebarWidth(Math.round(next));
    };
    const stop = () => {
      setResizing(false);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };

    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  const startSideResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = sideWidth;
    handle.setPointerCapture(event.pointerId);
    setSideResizing(true);

    // 右侧栏向左生长：拖动方向与左侧栏相反
    const onMove = (move: PointerEvent) => {
      const next = Math.min(SIDE_MAX, Math.max(SIDE_MIN, startWidth - (move.clientX - startX)));
      setSideWidth(Math.round(next));
    };
    const stop = () => {
      setSideResizing(false);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };

    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  // 右侧栏面板注册表：面板按当前状态决定是否可用，内容各自按需取数
  const sidePanels = useMemo<SidePanelItem[]>(
    () => [
      {
        id: 'startup',
        title: '启动信息',
        icon: <Rocket />,
        available: true,
        render: () => (
          <StartupPanel
            guiVersion={guiVersion}
            env={env}
            bridge={bridge}
            piVersion={piVersion}
            piShim={piShim}
            hasSession={Boolean(current)}
            meta={meta}
            update={update}
          />
        ),
      },
      {
        id: 'session',
        title: '会话',
        icon: <Session />,
        available: Boolean(current),
        render: () => (
          <SessionPanel
            title={title}
            cwd={current?.cwd ?? null}
            opening={opening}
            streaming={state.streaming}
            startup={startup}
            meta={meta}
            issues={issues}
          />
        ),
      },
      {
        id: 'context',
        title: '上下文',
        icon: <ContextEdit />,
        available: Boolean(current),
        render: () => (
          <ContextPanel
            context={context}
            loading={contextLoading}
            error={contextError}
            busy={contextBusy}
            streaming={state.streaming}
            onReload={() => void refreshContext()}
            onApply={(edits) => void applyContext(edits)}
          />
        ),
      },
    ],
    [
      guiVersion,
      env,
      bridge,
      piVersion,
      piShim,
      current,
      title,
      opening,
      startup,
      meta,
      issues,
      update,
      state.streaming,
      context,
      contextLoading,
      contextError,
      contextBusy,
      refreshContext,
      applyContext,
    ],
  );

  return (
    <div
      className={
        'shell' +
        (sidebarOpen ? '' : ' is-collapsed') +
        (resizing || sideResizing ? ' is-resizing' : '')
      }
      style={{ '--sidebar-w': `${sidebarWidth}px` } as CSSProperties}
    >
      <IconButton
        className="shell-toggle"
        label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
        onClick={() => setSidebarOpen((value) => !value)}
      >
        {sidebarOpen ? <PanelLeftClose /> : <PanelLeft />}
      </IconButton>

      <div className="shell-sidebar" aria-hidden={!sidebarOpen}>
        <SessionList
          sessions={sessions}
          runningIds={runningSessions}
          projects={projects}
          currentId={current?.id ?? null}
          currentCwd={current?.cwd ?? null}
          loading={loading}
          query={query}
          onQuery={setQuery}
          onSelect={(session) => void open(session)}
          onNewSession={(cwd) => void open(undefined, cwd)}
          onAddProject={() => void addProject()}
          onRefresh={() => void refresh()}
          onRename={(session, name) => void renameSession(session, name)}
          onDelete={(session) => void removeSession(session)}
          onOpenFolder={(session) => void openSessionFolder(session)}
          onOpenSettings={() => setSettingsOpen(true)}
          onListDir={listDir}
          onInsertPath={(path) => composerRef.current?.insertPath(path)}
          onNotice={notify}
          onRenameEntry={renameTreeEntry}
          onDeleteEntry={deleteTreeEntry}
          onRevealEntry={revealTreeEntry}
        />
      </div>

      {sidebarOpen && (
        <div
          className="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧栏宽度"
          aria-valuenow={sidebarWidth}
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const delta = event.key === 'ArrowRight' ? 16 : -16;
            setSidebarWidth((value) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, value + delta)));
          }}
        />
      )}

      <main className="workspace">
        <Header
          title={title}
          cwd={current?.cwd}
          logsOpen={showLogs}
          onToggleLogs={() => setShowLogs((value) => !value)}
          sideOpen={sideOpen}
          onToggleSide={() => setSideOpen((value) => !value)}
          context={meta?.stats?.context ?? null}
          onOpenContext={() => {
            // 无会话时面板会退回到启动信息，不做可用性判断
            setSideOpen(true);
            setSidePanel('session');
          }}
        />

        {state.error && (
          <div className="banner">
            <span className="banner-text">{state.error}</span>
            <div className="banner-actions">
              {!bridge?.running && (
                <button type="button" className="btn" onClick={() => void BridgeClient.start().catch(() => undefined)}>
                  重启桥接
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={() => dispatch({ type: 'error', message: null })}>
                关闭
              </button>
            </div>
          </div>
        )}

        {showLogs && (
          <div className="logs">
            {logs.length === 0 && <div className="logs-empty">暂无日志</div>}
            {logs.map((line, index) => (
              <div key={index} className={'log-line log-' + line.level}>
                <span className="log-level">{line.level}</span>
                <span>{line.message}</span>
              </div>
            ))}
          </div>
        )}

        <div className="chat">
          {current ? (
            <>
              <FileRefContext.Provider value={fileRefActions}>
                <Conversation
                  messages={state.messages}
                  queue={state.queue}
                  streaming={state.streaming}
                  opening={opening}
                  hasOlder={hasOlder}
                  loadingOlder={loadingOlder}
                  onLoadOlder={loadOlder}
                />
              </FileRefContext.Provider>
              {state.retry && (
                <div className="retry-banner" role="status">
                  <span className="retry-banner-text">
                    请求失败：{state.retry.errorMessage || '未知错误'}
                  </span>
                  <span className="retry-banner-meta">
                    第 {state.retry.attempt}/{state.retry.maxAttempts} 次自动重试，{formatRetryDelay(state.retry.delayMs)}后开始
                  </span>
                </div>
              )}
              <Composer
                ref={composerRef}
                streaming={state.streaming}
                bashRunning={bashRunning}
                draftKey={current.id ?? current.key}
                draftFrom={current.draftFrom ?? null}
                history={promptHistory}
                cwd={current.cwd ?? null}
                models={meta?.models ?? []}
                model={meta?.model ?? null}
                thinkingLevel={meta?.thinkingLevel ?? 'off'}
                thinkingLevels={meta?.thinkingLevels ?? []}
                commands={meta?.commands ?? []}
                onSearchFiles={searchFiles}
                onNotice={notify}
                onSend={(text, behavior, images) => void send(text, behavior, images)}
                onAbort={() => void abort()}
                onSelectModel={(provider, id) => void selectModel(provider, id)}
                onSelectThinking={(level) => void selectThinking(level)}
              />
            </>
          ) : (
            <div className="conversation is-empty">
              <div className="empty">
                <h2>还没有打开的会话</h2>
                <p className="empty-hint">
                  {bridge?.running
                    ? '从左侧项目名旁的 + 新建会话；还没有项目就先新建项目。'
                    : '桥接还没就绪，点右上角日志看具体报错。'}
                </p>
                <div className="empty-actions">
                  <button type="button" className="btn btn-primary" onClick={() => void addProject()}>
                    新建项目
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <StatusBar bridge={bridge} env={env} piVersion={piVersion} update={update} state={state} />

        {extUiRequest && (
          <ExtUi
            request={extUiRequest}
            onRespond={(id, response) => {
              // 长通知只是展示，关掉即可，不需要回给 pi
              if (extUiRequest.method === 'notice') {
                dispatch({ type: 'ui_answer', id });
                return;
              }
              void respondUi(id, response);
            }}
          />
        )}

        {askMessage && (
          <div className="confirm-backdrop" onClick={() => settleAsk(false)}>
            <div
              className="confirm-card"
              ref={confirmRef}
              role="dialog"
              aria-modal="true"
              aria-label="确认执行"
              onClick={(event) => event.stopPropagation()}
            >
              <h3 className="confirm-title">确认执行</h3>
              <p className="confirm-text">{askMessage}</p>
              <div className="confirm-actions">
                <button type="button" className="btn" onClick={() => settleAsk(false)}>
                  取消
                </button>
                <button type="button" className="btn btn-primary" autoFocus onClick={() => settleAsk(true)}>
                  继续
                </button>
              </div>
            </div>
          </div>
        )}

        {pickRequest && (
          <Picker
            title={pickRequest.title}
            note={pickRequest.note}
            items={pickRequest.items}
            onPick={(item) => settlePick(item.id)}
            onClose={() => settlePick(null)}
          />
        )}

        {notice && (
          <div className="toast" role="status">
            <span className="toast-text">{notice}</span>
            <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        )}
      </main>

      {sideOpen && (
        <div
          className="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧栏宽度"
          aria-valuenow={sideWidth}
          aria-valuemin={SIDE_MIN}
          aria-valuemax={SIDE_MAX}
          tabIndex={0}
          onPointerDown={startSideResize}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const delta = event.key === 'ArrowLeft' ? 16 : -16;
            setSideWidth((value) => Math.min(SIDE_MAX, Math.max(SIDE_MIN, value + delta)));
          }}
        />
      )}

      {sideOpen && (
        <SidePanel
          width={sideWidth}
          items={sidePanels}
          activeId={sidePanel}
          onSelect={setSidePanel}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          client={client}
          cwd={current?.cwd ?? null}
          models={meta?.models ?? []}
          bridge={bridge}
          env={env}
          guiVersion={guiVersion}
          update={update}
          issues={issues}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
