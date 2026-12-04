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
import { Composer } from './components/Composer.tsx';
import { Conversation } from './components/Conversation.tsx';
import { ExtUi, type UiResponse } from './components/ExtUi.tsx';
import { Header } from './components/Header.tsx';
import { IconButton } from './components/IconButton.tsx';
import { Picker, type PickItem } from './components/Picker.tsx';
import { SessionList, type Project } from './components/SessionList.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { PanelLeft, PanelLeftClose } from './components/icons.tsx';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  BridgeClient,
  type BridgeStatus,
  type EnvReport,
  type FileHit,
  type ImagePayload,
  type LogLine,
  type MetaInfo,
  type PromptBehavior,
  type PromptResult,
  type SessionSummary,
} from './lib/ipc.ts';
import { initialState, reducer, type Block } from './state/store.ts';
import { BUILTIN_COMMANDS, isRuntimeCommandAllowed, parseBuiltin, type ParsedBuiltin } from './lib/commands.ts';
import { flattenTree, type TreeNode } from './lib/session-tree.ts';
import { useFocusTrap } from './lib/use-focus-trap.ts';

interface Current {
  key: string;
  id: string | null;
  title: string;
  cwd?: string;
}

const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 560;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

  const currentKey = useRef<string | null>(null);
  const openSeq = useRef(0);
  // 桥接换代会发生在 onRecord 的闭包里，那里读不到最新 state，只能靠 ref 传
  const streamingRef = useRef(false);
  const notifyRef = useRef<(message: string) => void>(() => {});
  const listed = current?.id ? sessions.find((session) => session.id === current.id) : undefined;
  const title = listed?.name || listed?.preview || current?.title || 'Pi GUI';

  useEffect(() => {
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [title]);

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
            // 新桥接不可能在跑上一轮，本地却挂着 streaming：旧桥接没了，且新桥接不会为它推 settled
            if (streamingRef.current) {
              dispatch({ type: 'interrupt_run' });
              notifyRef.current('连接已重建，上一轮回复已中断；发一条消息即可恢复当前会话');
            }
          }
          if (record?.type === 'fatal') dispatch({ type: 'error', message: record.error?.message ?? '桥接初始化失败' });
          if (record?.type === 'event' && record.sessionKey === currentKey.current) {
            dispatch({ type: 'event', event: record.event });
          }
        },
        onLog: (line) => setLogs((prev) => [...prev.slice(-199), line]),
        onStatus: (status) => setBridge(status),
      })
      .then(() => BridgeClient.env())
      .then((report) => alive && setEnv(report))
      .catch((error: unknown) => alive && dispatch({ type: 'error', message: messageOf(error) }));

    return () => {
      alive = false;
      client.disconnect();
    };
  }, [client]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await client.request<{ sessions: SessionSummary[] }>('sessions', {}, 30000);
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

  const open = useCallback(
    async (target?: SessionSummary, cwd?: string) => {
      const dir = target?.cwd ?? cwd;
      const key = target?.id ?? `new-${Date.now()}`;
      const seq = openSeq.current + 1;
      openSeq.current = seq;
      currentKey.current = key;
      setCurrent({ key, id: target?.id ?? null, title: target?.name || target?.preview || '新会话', cwd: dir });
      setCurrentPath(target?.path ?? null);
      setMeta(null);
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
      const openPromise = client
        .request<{ sessionId: string | null }>('open', { key, options }, 90000)
        .then((opened) => {
          if (stale()) return;
          if (opened.sessionId) {
            setCurrent((value) => (value && value.key === key ? { ...value, id: opened.sessionId } : value));
          }
        })
        .catch((error: unknown) => {
          if (!stale()) dispatch({ type: 'error', message: messageOf(error) });
        });

      if (target?.path) {
        try {
          const history = await client.request<{ messages: unknown[]; before: number; hasMore: boolean }>(
            'history',
            { path: target.path, limit: 60 },
            30000,
          );
          if (stale()) return;
          dispatch({ type: 'hydrate', messages: history.messages });
          setOlderCursor(history.before);
          setHasOlder(history.hasMore);
        } catch (error) {
          if (!stale()) dispatch({ type: 'error', message: messageOf(error) });
        } finally {
          if (!stale()) setOpening(false);
        }
      } else {
        try {
          await openPromise;
        } finally {
          if (!stale()) setOpening(false);
        }
      }

      void openPromise.then(() => {
        if (stale()) return;
        return client
          .request<MetaInfo>('meta', { key }, 60000)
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
        'history',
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
        'files',
        { cwd, query: text, limit: 40 },
        20000,
      );
      return result.files;
    },
    [client, current?.cwd],
  );

  const selectModel = useCallback(
    async (provider: string, id: string) => {
      if (!current) return;
      try {
        await client.request('set_model', { key: current.key, provider, model: id }, 30000);
        const info = await client.request<MetaInfo>('meta', { key: current.key }, 60000);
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
        await client.request('set_thinking', { key: current.key, level }, 30000);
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

  // fork / clone 已把结果写进新会话文件：关掉旧进程再按 id 打开，避免两个 key 指向同一文件
  const adoptSession = useCallback(
    async (sessionId: string | null) => {
      if (!current) return;
      const cwd = current.cwd ?? null;
      try {
        await client.request('close', { key: current.key }, 30000);
      } catch {
        // 关不掉不影响后面按文件重开
      }
      const known = sessions.find((item) => item.id === sessionId);
      if (known) {
        await open(known);
      } else if (sessionId && cwd) {
        await open({ id: sessionId, cwd } as SessionSummary, cwd);
      } else if (cwd) {
        await open(undefined, cwd);
      }
      await refresh();
    },
    [client, current, open, refresh, sessions],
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
      const { invoke } = await import('@tauri-apps/api/core');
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
        await client.request('rename_session', { id: session.id, path: session.path, name }, 30000);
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
        await client.request('delete_session', { id: session.id, path: session.path }, 30000);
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
        const { invoke } = await import('@tauri-apps/api/core');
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
        await client.request('respond_ui', { key: current.key, id, response }, 15000);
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
          }>('compact', { key, instructions: builtin.arg || null }, 900000);
          const history = await client.request<{ messages: unknown[] }>('messages', { key }, 60000);
          dispatch({ type: 'hydrate', messages: history.messages });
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
          await client.request('set_name', { key, name: builtin.arg }, 30000);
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
          const result = await client.request<{ path: string }>('export', { key }, 180000);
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
          }>('stats', { key }, 60000);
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
            'fork_messages',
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
          const forked = await client.request<{ cancelled: boolean; sessionId?: string | null }>(
            'fork',
            { key, entryId: picked },
            180000,
          );
          if (forked.cancelled) {
            notify('分叉被 pi 取消');
            return;
          }
          await adoptSession(forked.sessionId ?? null);
          notify('已从该提问分叉出新会话');
          return;
        }
        case 'clone': {
          const ok = await askConfirm('会在当前位置复制一份新会话，原会话保留。继续？');
          if (!ok) return;
          const cloned = await client.request<{ cancelled: boolean; sessionId?: string | null }>(
            'clone',
            { key },
            180000,
          );
          if (cloned.cancelled) {
            notify('复制被 pi 取消');
            return;
          }
          await adoptSession(cloned.sessionId ?? null);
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
            'tree',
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
          const forked = await client.request<{ cancelled: boolean; sessionId?: string | null }>(
            'fork',
            { key, entryId: picked },
            180000,
          );
          if (forked.cancelled) {
            notify('分叉被 pi 取消');
            return;
          }
          await adoptSession(forked.sessionId ?? null);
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
      selectModel,
      selectThinking,
      sessions,
      state.messages,
    ],
  );

  const send = useCallback(
    async (text: string, behavior?: PromptBehavior, images?: ImagePayload[]) => {
      if (!current) return;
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
      try {
        await client.request<PromptResult>(
          'prompt',
          {
            key: current.key,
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
        // 这一轮已经没有下游能推 settled 了，本地必须收尾，否则停止按钮会一直挂着
        dispatch({ type: 'interrupt_run' });
        dispatch({ type: 'error', message: messageOf(error) });
      } finally {
        void refresh();
      }
    },
    [client, current, meta?.commands, notify, refresh, runBuiltin],
  );

  const promptHistory = useMemo(
    () =>
      state.messages
        .filter((message) => message.role === 'user')
        .map((message) =>
          message.blocks
            .filter((block): block is Extract<Block, { kind: 'text' }> => block.kind === 'text')
            .map((block) => block.text)
            .join('\n')
            .trim(),
        )
        .filter(Boolean),
    [state.messages],
  );

  const abort = useCallback(async () => {
    if (!current) return;
    try {
      const result = await client.request<{ aborted: boolean; reason?: string }>(
        'abort',
        { key: current.key },
        30000,
      );
      // 后端说没有这个会话，说明本来没在跑；正常中断不在这里收尾，交给随后的 agent_settled 打断回复
      if (!result?.aborted) {
        dispatch({ type: 'interrupt_run' });
        notify('会话已断开，这一轮已结束；发一条消息即可恢复当前会话');
      }
    } catch (error) {
      // 请求本身失败说明桥接没响应，这种情况下 settled 也不会到达
      dispatch({ type: 'interrupt_run' });
      dispatch({ type: 'error', message: messageOf(error) });
    }
  }, [client, current, notify]);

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

  return (
    <div
      className={'shell' + (sidebarOpen ? '' : ' is-collapsed') + (resizing ? ' is-resizing' : '')}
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
        />
      </div>

      {sidebarOpen && (
        <div
          className="split-handle"
          role="separator"
          aria-orientation="vertical"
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
              <Conversation
                messages={state.messages}
                streaming={state.streaming}
                opening={opening}
                hasOlder={hasOlder}
                loadingOlder={loadingOlder}
                onLoadOlder={loadOlder}
              />
              <Composer
                streaming={state.streaming}
                draftKey={current.id ?? current.key}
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

        <StatusBar bridge={bridge} env={env} piVersion={piVersion} state={state} />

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
    </div>
  );
}
