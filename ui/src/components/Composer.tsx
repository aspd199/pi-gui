import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CommandInfo, FileHit, ImagePayload, ModelInfo, PromptBehavior } from '../lib/ipc.ts';
import { BUILTIN_COMMANDS, isRuntimeCommandAllowed, parseBashInput, parseBuiltin } from '../lib/commands.ts';
import { MenuSelect } from './MenuSelect.tsx';
import { ArrowUp, FileText, Paperclip, Stop, Terminal } from './icons.tsx';

type Panel = 'files' | 'commands';

interface PanelItem {
  id: string;
  label: string;
  hint?: string;
  tag?: string;
}

const SOURCE_TAG: Record<string, string> = {
  extension: '扩展',
  prompt: '模板',
  skill: '技能',
};

// 图片在 pi 侧是 ImageContent：base64 正文 + mimeType，预览用 data URL
interface AttachedImage extends ImagePayload {
  id: string;
  name: string;
  size: number;
  preview: string;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const IMAGE_LIMIT = 8 * 1024 * 1024;

const TRIGGER_RE = /(^|\s)([@/])((?:"[^"]*"?)|[^\s]*)$/;

function parseTrigger(text: string, caret: number) {
  const match = TRIGGER_RE.exec(text.slice(0, caret));
  if (!match) return null;
  const raw = match[3] ?? '';
  return {
    kind: (match[2] === '@' ? 'files' : 'commands') as Panel,
    query: raw.startsWith('"') ? raw.slice(1).replace(/"$/, '') : raw,
    start: match.index + (match[1]?.length ?? 0),
  };
}

function atToken(path: string): string {
  return /\s/.test(path) ? `@"${path}" ` : `@${path} `;
}

const THINKING_LABELS: Record<string, string> = {
  off: '关闭',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
};

export interface ComposerHandle {
  insertPath: (path: string) => void;
}

export const Composer = forwardRef<ComposerHandle, {
  streaming: boolean;
  bashRunning: boolean;
  draftKey: string;
  // draftKey 由占位 key 变成正式会话 id 时传入旧 key：只转移草稿，不重置输入
  draftFrom?: string | null;
  history: string[];
  cwd: string | null;
  models: ModelInfo[];
  model: ModelInfo | null;
  thinkingLevel: string;
  thinkingLevels: string[];
  commands: CommandInfo[];
  onSearchFiles: (query: string) => Promise<FileHit[]>;
  onNotice: (message: string) => void;
  onSend: (text: string, behavior?: PromptBehavior, images?: ImagePayload[]) => void;
  onAbort: () => void;
  onSelectModel: (provider: string, id: string) => void;
  onSelectThinking: (level: string) => void;
}>(function Composer({
  streaming,
  bashRunning,
  draftKey,
  draftFrom,
  history,
  cwd,
  models,
  model,
  thinkingLevel,
  thinkingLevels,
  commands,
  onSearchFiles,
  onNotice,
  onSend,
  onAbort,
  onSelectModel,
  onSelectThinking,
}, ref) {
  const [value, setValue] = useState('');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [files, setFiles] = useState<FileHit[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [mode, setMode] = useState<PromptBehavior>('steer');
  const [dragging, setDragging] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [modelSignal, setModelSignal] = useState(0);
  const [thinkingSignal, setThinkingSignal] = useState(0);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef('');
  const stashRef = useRef('');
  // 草稿每键同步写会卡顿：停止输入 300ms 再落盘，切会话/卸载时立即冲刷
  const draft = useRef<{ key: string; text: string }>({ key: draftKey, text: value });
  const draftFromRef = useRef<string | null>(draftFrom ?? null);
  draftFromRef.current = draftFrom ?? null;
  const draftTimer = useRef<number | null>(null);

  valueRef.current = value;

  useEffect(() => {
    // 新会话拿到正式 id 只是草稿换归属，不能当成切会话清空正在输入的内容
    if (draftKey !== draft.current.key && draftFromRef.current === draft.current.key) return;
    const saved = localStorage.getItem('draft:' + draftKey) ?? '';
    setValue(saved);
    valueRef.current = saved;
    setPanel(null);
    setHistoryIndex(-1);
    setImages([]);
    inputRef.current?.focus();
  }, [draftKey]);

  useEffect(() => {
    if (draft.current.key !== draftKey) {
      if (draftTimer.current) {
        window.clearTimeout(draftTimer.current);
        draftTimer.current = null;
      }
      const { key, text } = draft.current;
      const carried = draftFromRef.current === key;
      draft.current = { key: draftKey, text: value };
      if (carried) {
        localStorage.removeItem('draft:' + key);
        if (value) localStorage.setItem('draft:' + draftKey, value);
        else localStorage.removeItem('draft:' + draftKey);
        return;
      }
      if (text) localStorage.setItem('draft:' + key, text);
      else localStorage.removeItem('draft:' + key);
      return;
    }
    draft.current = { key: draftKey, text: value };
    if (draftTimer.current) window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => {
      draftTimer.current = null;
      const entry = draft.current;
      if (entry.text) localStorage.setItem('draft:' + entry.key, entry.text);
      else localStorage.removeItem('draft:' + entry.key);
    }, 300);
  }, [value, draftKey]);

  useEffect(
    () => () => {
      if (draftTimer.current) window.clearTimeout(draftTimer.current);
      const { key, text } = draft.current;
      if (text) localStorage.setItem('draft:' + key, text);
    },
    [],
  );

  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = Math.min(node.scrollHeight, 180) + 'px';
  }, [value, draftKey]);

  useEffect(() => {
    if (panel !== 'files') return;
    let alive = true;
    setFilesLoading(true);
    const timer = window.setTimeout(() => {
      onSearchFiles(query)
        .then((hits) => {
          if (!alive) return;
          setFiles(hits);
          setIndex(0);
        })
        .catch(() => {
          if (alive) setFiles([]);
        })
        .finally(() => {
          if (alive) setFilesLoading(false);
        });
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [panel, query, onSearchFiles]);

  const items = useMemo<PanelItem[]>(() => {
    if (panel === 'files') {
      return files.map((file) => ({ id: file.path, label: file.name, hint: file.dir }));
    }
    if (panel === 'commands') {
      const needle = query.toLowerCase();
      const hit = (name: string, description: string) =>
        !needle || name.toLowerCase().includes(needle) || description.toLowerCase().includes(needle);
      const runtime = commands.filter(
        (command) => isRuntimeCommandAllowed(command.source) && hit(command.name, command.description),
      );
      const runtimeNames = new Set(runtime.map((command) => command.name));
      return [
        ...BUILTIN_COMMANDS.filter(
          (command) => !runtimeNames.has(command.name) && hit(command.name, command.description),
        ).map((command) => ({
          id: command.name,
          label: '/' + command.name + (command.argHint ? ' ' + command.argHint : ''),
          hint: command.description,
          tag: '内置',
        })),
        ...runtime.map((command) => ({
          id: command.name,
          label: '/' + command.name,
          hint: command.description,
          tag: SOURCE_TAG[command.source] ?? command.source,
        })),
      ];
    }
    return [];
  }, [panel, files, commands, query]);

  const modelItems = useMemo(
    () =>
      models.map((item) => ({
        id: `${item.provider}/${item.id}`,
        label: item.name,
        hint: item.images ? '支持图片' : undefined,
        group: item.provider,
      })),
    [models],
  );

  const thinkingItems = useMemo(
    () =>
      [...new Set([...thinkingLevels, 'off'])].map((level) => ({
        id: level,
        label: THINKING_LABELS[level] ?? level,
      })),
    [thinkingLevels],
  );

  const detect = (text: string, caret: number) => {
    const trigger = parseTrigger(text, caret);
    if (trigger) {
      if (trigger.kind !== panel) setIndex(0);
      setPanel(trigger.kind);
      setQuery(trigger.query);
    } else {
      setPanel(null);
    }
  };

  const setCaret = (node: HTMLTextAreaElement, position: number) => {
    requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(position, position);
    });
  };

  const accept = (item: PanelItem) => {
    const node = inputRef.current;
    if (!node) return;
    const caret = node.selectionStart ?? node.value.length;
    const trigger = parseTrigger(node.value, caret);
    const start = trigger ? trigger.start : caret;
    const insert = panel === 'files' ? atToken(item.id) : `/${item.id} `;
    const next = node.value.slice(0, start) + insert + node.value.slice(caret);
    setValue(next);
    setPanel(null);
    setCaret(node, start + insert.length);
  };

  // pi 的 @ 引用按 cwd 相对路径最稳，绝对路径只用于工作目录之外的文件
  const relativize = (raw: string) => {
    const normalized = raw.replace(/\\/g, '/');
    const base = (cwd ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (base && normalized.toLowerCase().startsWith(base.toLowerCase() + '/')) {
      return normalized.slice(base.length + 1);
    }
    return normalized;
  };

  const insertPaths = (paths: string[]) => {
    if (paths.length === 0) return;
    const tokens = paths.map((path) => atToken(relativize(path))).join('');
    const current = valueRef.current;
    const glue = current && !/\s$/.test(current) ? ' ' : '';
    const next = current + glue + tokens;
    valueRef.current = next;
    setValue(next);
    setPanel(null);
    const node = inputRef.current;
    if (node) setCaret(node, next.length);
  };

  useImperativeHandle(ref, () => ({ insertPath: (path: string) => insertPaths([path]) }), [cwd]);

  const imageAllowed = () => {
    if (model && !model.images) {
      onNotice(`当前模型 ${model.name} 不支持图片输入，请先切换支持视觉的模型`);
      return false;
    }
    return true;
  };

  const pushImages = (next: AttachedImage[]) => {
    if (next.length === 0) return;
    setImages((list) => {
      const merged = [...list];
      for (const item of next) {
        if (merged.length >= 6) {
          onNotice('一次最多附 6 张图片');
          break;
        }
        if (merged.some((item2) => item2.name === item.name && item2.size === item.size)) continue;
        merged.push(item);
      }
      return merged;
    });
  };

  // 原生拖放只给路径，字节得在 Rust 侧读；粘贴给的是 File，可直接读
  const addImagePaths = async (paths: string[]) => {
    const candidates = paths.filter((path) => IMAGE_EXT.test(path));
    if (candidates.length === 0) return false;
    if (!imageAllowed()) return true;
    const added: AttachedImage[] = [];
    for (const path of candidates) {
      try {
        const payload = await invoke<{ mimeType: string; data: string; name: string; size: number }>(
          'read_image',
          { path },
        );
        added.push({
          type: 'image',
          id: `${Date.now()}-${added.length}`,
          name: payload.name,
          size: payload.size,
          mimeType: payload.mimeType,
          data: payload.data,
          preview: `data:${payload.mimeType};base64,${payload.data}`,
        });
      } catch (error) {
        onNotice('读取图片失败：' + (error instanceof Error ? error.message : String(error)));
      }
    }
    pushImages(added);
    return true;
  };

  const addImageFiles = async (files: File[]) => {
    const list = files.filter((file) => file.type.startsWith('image/'));
    if (list.length === 0) return false;
    if (!imageAllowed()) return true;
    const added: AttachedImage[] = [];
    for (const file of list) {
      if (file.size > IMAGE_LIMIT) {
        onNotice(`${file.name} 超过 8 MB，已跳过`);
        continue;
      }
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (const byte of buffer) binary += String.fromCharCode(byte);
      const data = btoa(binary);
      added.push({
        type: 'image',
        id: `${Date.now()}-${added.length}`,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'image/png',
        data,
        preview: `data:${file.type || 'image/png'};base64,${data}`,
      });
    }
    pushImages(added);
    return true;
  };

  // 一个按钮同时管两类附件：图片进图片区，其它文件按 @ 路径插入
  const pickAttachments = async () => {
    try {
      const picked = await invoke<string[]>('pick_files');
      if (picked.length === 0) {
        inputRef.current?.focus();
        return;
      }
      await splitRef.current(picked);
    } catch (error) {
      onNotice('打开文件对话框失败：' + (error instanceof Error ? error.message : String(error)));
    }
  };

  const splitPaths = async (paths: string[]) => {
    const imagePaths = paths.filter((path) => IMAGE_EXT.test(path));
    const otherPaths = paths.filter((path) => !IMAGE_EXT.test(path));
    if (imagePaths.length > 0) await addImagePaths(imagePaths);
    if (otherPaths.length > 0) insertPaths(otherPaths);
  };
  // 拖放监听只挂一次，用 ref 拿到最新一版处理函数（model / cwd 会变）
  const splitRef = useRef(splitPaths);
  splitRef.current = splitPaths;

  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;

    const inside = (position?: { x: number; y: number }) => {
      const node = cardRef.current;
      if (!node || !position) return false;
      const rect = node.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const x = position.x / scale;
      const y = position.y / scale;
      return x >= rect.left && x <= rect.right && y >= rect.top - 16 && y <= rect.bottom;
    };

    void (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload as unknown as {
            type: string;
            position?: { x: number; y: number };
            paths?: string[];
          };
          if (payload.type === 'enter' || payload.type === 'over') {
            setDragging(inside(payload.position));
          } else if (payload.type === 'drop') {
            setDragging(false);
            if (inside(payload.position) && payload.paths?.length) void splitRef.current(payload.paths);
          } else {
            setDragging(false);
          }
        });
        if (dead) unlisten();
        else off = unlisten;
      } catch {
        // 浏览器环境没有窗口级拖放事件，退回 HTML5 drop
      }
    })();

    return () => {
      dead = true;
      off?.();
    };
  }, []);

  const browse = (delta: number): boolean => {
    if (history.length === 0) return false;
    if (historyIndex === -1) {
      if (delta > 0) return false;
      stashRef.current = value;
      const next = history.length - 1;
      setHistoryIndex(next);
      setValue(history[next]);
      const node = inputRef.current;
      if (node) setCaret(node, history[next].length);
      return true;
    }
    const next = historyIndex + delta;
    if (next >= history.length) {
      setHistoryIndex(-1);
      setValue(stashRef.current);
      const node = inputRef.current;
      if (node) setCaret(node, stashRef.current.length);
      return true;
    }
    if (next < 0) return true;
    setHistoryIndex(next);
    setValue(history[next]);
    const node = inputRef.current;
    if (node) setCaret(node, history[next].length);
    return true;
  };

  const submit = (behavior?: PromptBehavior) => {
    const trimmed = value.trim();
    const text = trimmed || (images.length > 0 ? '看看这张图' : '');
    if (!text) return;
    const bash = parseBashInput(text);
    if (bash && images.length > 0) {
      onNotice('bash 命令不能附带图片，先移除图片再执行');
      return;
    }
    if (bash && bashRunning) {
      onNotice('bash 命令正在运行，先停止它再执行新的');
      return;
    }
    const builtin = parseBuiltin(text);
    // 这两个命令不带参数时在本地打开选择器，不发给模型
    if (builtin?.action === 'model' && !builtin.arg) {
      setValue('');
      setPanel(null);
      setModelSignal((value) => value + 1);
      return;
    }
    if (builtin?.action === 'thinking' && !builtin.arg) {
      setValue('');
      setPanel(null);
      setThinkingSignal((value) => value + 1);
      return;
    }
    setValue('');
    setPanel(null);
    setHistoryIndex(-1);
    const payload: ImagePayload[] = images.map((item) => ({
      type: 'image',
      data: item.data,
      mimeType: item.mimeType,
    }));
    if (payload.length > 0) setImages([]);
    onSend(text, behavior, payload.length > 0 ? payload : undefined);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (panel) {
      if (items.length === 0) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter') {
          event.preventDefault();
        }
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setIndex((current) => (current + 1) % items.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setIndex((current) => (current - 1 + items.length) % items.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        accept(items[Math.min(index, items.length - 1)]);
        return;
      }
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      if (panel) setPanel(null);
      else if (streaming || bashRunning) onAbort();
      else if (bashDraft) {
        setValue('');
        setPanel(null);
        setHistoryIndex(-1);
      }
      return;
    }

    if (event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return;
      if (event.shiftKey) return;
      event.preventDefault();
      submit(event.altKey && streaming ? 'followUp' : streaming ? mode : undefined);
      return;
    }

    if (!panel && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      const node = inputRef.current;
      const caret = node?.selectionStart ?? 0;
      const collapsed = node ? node.selectionStart === node.selectionEnd : true;
      const edge =
        historyIndex !== -1 ||
        (event.key === 'ArrowUp' ? caret === 0 : caret === (node?.value.length ?? 0));
      if (collapsed && edge && browse(event.key === 'ArrowUp' ? -1 : 1)) {
        event.preventDefault();
      }
    }
  };

  const sendLabel = streaming ? (mode === 'steer' ? '引导智能体' : '排队后续消息') : '发送';
  const bashDraft = value.trimStart().startsWith('!');
  const bashExcluded = bashDraft && value.trimStart().startsWith('!!');
  const bashInput = parseBashInput(value);
  const actionLabel = bashInput
    ? bashInput.excludeFromContext
      ? '执行 bash 命令（不进入上下文）'
      : '执行 bash 命令'
    : sendLabel;

  return (
    <div className="composer">
      {dragging && <div className="composer-drop-hint">松开以引用文件</div>}

      {panel && (
        <div className="composer-panel">
          <div className="composer-panel-head">
            <span className="composer-panel-title">
              {panel === 'files' ? <FileText size={13} /> : <Terminal size={13} />}
              {panel === 'files' ? '文件' : '命令'}
            </span>
            <span className="composer-panel-keys">↑↓ 选择 · Enter 插入 · Esc 关闭</span>
          </div>
          <div className="composer-panel-list">
            {items.length === 0 && (
              <p className="composer-panel-empty">
                {panel === 'files'
                  ? filesLoading
                    ? '正在搜索文件…'
                    : '没有匹配的文件'
                  : '没有匹配的命令'}
              </p>
            )}
            {items.map((item, itemIndex) => (
              <button
                type="button"
                key={item.id}
                className={
                  'composer-panel-item' + (itemIndex === index ? ' is-active' : '')
                }
                onMouseEnter={() => setIndex(itemIndex)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  accept(item);
                }}
              >
                <span className="composer-panel-label">{item.label}</span>
                {item.tag && <span className="composer-panel-tag">{item.tag}</span>}
                {item.hint && <span className="composer-panel-hint">{item.hint}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        className={
          'composer-card' +
          (dragging ? ' is-dropping' : '') +
          (bashDraft ? ' is-bash' : '') +
          (bashExcluded ? ' is-bash-excluded' : '')
        }
        ref={cardRef}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          const dropped = Array.from(event.dataTransfer.files ?? []);
          setDragging(false);
          if (dropped.length === 0) return;
          event.preventDefault();
          // Tauri 的原生拖放会拦掉 HTML5 drop，那条路走上面的窗口级事件；这里只兜浏览器模式
          const imageFiles = dropped.filter((file) => file.type.startsWith('image/'));
          if (imageFiles.length > 0) {
            void addImageFiles(imageFiles);
            return;
          }
          const paths = dropped
            .map((file) => (file as File & { path?: string }).path)
            .filter((path): path is string => Boolean(path));
          if (paths.length > 0) void splitRef.current(paths);
        }}
      >
        {images.length > 0 && (
          <div className="composer-attachments">
            {images.map((item) => (
              <div className="composer-attachment" key={item.id}>
                <img src={item.preview} alt={item.name} />
                <button
                  type="button"
                  className="composer-attachment-remove"
                  aria-label={'移除 ' + item.name}
                  title={'移除 ' + item.name}
                  onClick={() => setImages((list) => list.filter((entry) => entry.id !== item.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          placeholder="给 pi 发消息…  输入 @ 选文件，/ 选命令，可直接粘贴图片"
          aria-label="消息输入框"
          onChange={(event) => {
            setValue(event.target.value);
            setHistoryIndex(-1);
            detect(event.target.value, event.target.selectionStart ?? 0);
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData?.files ?? []);
            if (files.length === 0) return;
            event.preventDefault();
            void addImageFiles(files);
          }}
          onClick={(event) =>
            detect(event.currentTarget.value, event.currentTarget.selectionStart ?? 0)
          }
          onKeyDown={onKeyDown}
        />

        <div className="composer-row">
          <div className="composer-tools">
            <button
              type="button"
              className="icon-btn"
              title="附加文件或图片"
              aria-label="附加文件或图片"
              onClick={() => void pickAttachments()}
            >
              <Paperclip />
            </button>
          </div>

          {bashDraft && (
            <span
              className="composer-bash-hint"
              title="! 开头的命令直接执行并记入上下文；!! 开头的命令执行但不进入模型上下文"
            >
              {bashExcluded ? 'bash · 不进入上下文' : 'bash'}
            </span>
          )}

          <div className="composer-right">
            <MenuSelect
              label={model?.name ?? '模型'}
              title="选择模型"
              items={modelItems}
              value={model ? `${model.provider}/${model.id}` : null}
              searchable
              openSignal={modelSignal}
              onSelect={(id) => {
                const [provider, ...rest] = id.split('/');
                onSelectModel(provider, rest.join('/'));
              }}
            />
            <MenuSelect
              label="思考"
              title="思考等级"
              items={thinkingItems}
              value={thinkingLevel}
              openSignal={thinkingSignal}
              onSelect={onSelectThinking}
            />

            {streaming && (
              <div className="composer-mode" role="tablist" aria-label="发送模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'steer'}
                  className={mode === 'steer' ? 'is-active' : ''}
                  onClick={() => setMode('steer')}
                >
                  引导
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'followUp'}
                  className={mode === 'followUp' ? 'is-active' : ''}
                  onClick={() => setMode('followUp')}
                >
                  后续
                </button>
              </div>
            )}

            {(streaming || bashRunning) && (
              <button
                type="button"
                className="composer-send is-stop"
                title={streaming ? '中断' : '停止 bash 命令'}
                aria-label={streaming ? '中断' : '停止 bash 命令'}
                onClick={onAbort}
              >
                <Stop size={13} />
              </button>
            )}

            <button
              type="button"
              className="composer-send"
              title={actionLabel}
              aria-label={actionLabel}
              onClick={() => submit(streaming ? mode : undefined)}
              disabled={!value.trim() && images.length === 0}
            >
              <ArrowUp size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
