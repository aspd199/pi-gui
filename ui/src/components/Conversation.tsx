import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Block, ChatMessage, PromptQueue } from '../state/store.ts';
import { ChevronRight, Spinner } from './icons.tsx';
import { MessageItem } from './MessageItem.tsx';

interface PromptEntry {
  id: string;
  index: number;
  text: string;
}

type ProcessEntry = { message: ChatMessage; hideMeta?: boolean };

type Segment =
  | { kind: 'user'; key: string; message: ChatMessage }
  | { kind: 'final'; key: string; message: ChatMessage }
  | { kind: 'bash'; key: string; message: ChatMessage }
  | { kind: 'process'; key: string; entries: ProcessEntry[] };

function hasFinalText(blocks: Block[]): boolean {
  return blocks.some((block) => block.kind === 'text' && block.text.trim().length > 0);
}

// 一条助手消息里，最后一段连续文本才是最终回复；前面的思考、工具调用和过程说明都算执行过程
function splitReply(message: ChatMessage): { final: ChatMessage | null; process: ProcessEntry | null } {
  if (message.role !== 'assistant') return { final: null, process: { message } };
  if (message.errorMessage) return { final: message, process: null };
  const blocks = message.blocks;
  let start = 0;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].kind !== 'text') {
      start = i + 1;
      break;
    }
  }
  const finalBlocks = blocks.slice(start);
  if (!hasFinalText(finalBlocks)) return { final: null, process: { message } };
  const final: ChatMessage = { ...message, blocks: finalBlocks };
  const process: ProcessEntry | null =
    start > 0
      ? {
          message: {
            ...message,
            id: `${message.id}#process`,
            blocks: blocks.slice(0, start),
          },
          hideMeta: true,
        }
      : null;
  return { final, process };
}

// 一轮回复里，最后一条助手消息的收尾文本是最终回复，其余都属于执行过程
function splitSegments(messages: ChatMessage[]): Segment[] {
  const segments: Segment[] = [];
  let runKey: string | null = null;
  let pending: ChatMessage[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    const key = runKey ?? pending[0].id;
    const last = pending[pending.length - 1];
    const tail = splitReply(last);
    const entries: ProcessEntry[] = pending.slice(0, -1).map((message) => ({ message }));
    if (tail.process) entries.push(tail.process);
    if (entries.length > 0) segments.push({ kind: 'process', key: `process-${key}`, entries });
    if (tail.final) segments.push({ kind: 'final', key: `final-${last.id}`, message: tail.final });
    pending = [];
    runKey = null;
  };

  for (const message of messages) {
    if (message.role === 'user') {
      flush();
      segments.push({ kind: 'user', key: message.id, message });
      continue;
    }
    // 用户自己执行的 bash 不折进执行过程，始终直接可见
    if (message.role === 'bash') {
      flush();
      segments.push({ kind: 'bash', key: message.id, message });
      continue;
    }
    if (runKey === null) runKey = message.id;
    pending.push(message);
  }
  flush();
  return segments;
}

function ProcessGroup({ entries }: { entries: ProcessEntry[] }) {
  const [open, setOpen] = useState(false);
  let thinking = 0;
  let tools = 0;
  let runningTool: string | null = null;
  let interrupted = false;
  let live = false;

  for (const entry of entries) {
    const message = entry.message;
    if (message.streaming) live = true;
    if (message.interrupted) interrupted = true;
    for (const block of message.blocks) {
      if (block.kind === 'thinking') thinking += 1;
      if (block.kind === 'tool') {
        tools += 1;
        if (block.status === 'running') {
          live = true;
          runningTool = block.name;
        }
      }
    }
  }

  const stats =
    [
      thinking > 0 ? `思考 ${thinking} 次` : null,
      tools > 0 ? `工具调用 ${tools} 次` : null,
      runningTool ? `正在调用 ${runningTool}` : live ? '正在生成' : null,
    ]
      .filter(Boolean)
      .join(' · ') || `${entries.length} 条过程消息`;

  return (
    <section className={'process' + (open ? ' is-open' : '')}>
      <button
        type="button"
        className="process-head"
        aria-expanded={open}
        title={open ? '收起执行过程' : '展开执行过程'}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight size={14} className="process-caret" />
        <span className="process-title">
          {interrupted && !live ? '执行过程（已中断）' : '执行过程'}
        </span>
        <span className="process-stats">{stats}</span>
        {live && (
          <span className="process-running" aria-hidden>
            <Spinner size={12} />
          </span>
        )}
      </button>
      {open && (
        <div className="process-body">
          {entries.map((entry) => (
            <MessageItem
              key={entry.message.id}
              message={entry.message}
              hideMeta={entry.hideMeta}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function promptTextOf(message: ChatMessage): string {
  const text = message.blocks
    .filter((block): block is Extract<Block, { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
  return text || '（无文本提示词）';
}

function ConversationRail({
  prompts,
  scrollerRef,
}: {
  prompts: PromptEntry[];
  scrollerRef: RefObject<HTMLDivElement | null>;
}) {
  const [positions, setPositions] = useState<Record<string, number>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const total = Math.max(1, scroller.scrollHeight);
    const next: Record<string, number> = {};
    for (const prompt of prompts) {
      const element = scroller.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(prompt.id)}"]`);
      if (!element) continue;
      const docTop = element.getBoundingClientRect().top - scrollerRect.top + scroller.scrollTop;
      next[prompt.id] = Math.min(0.96, Math.max(0.04, docTop / total));
    }
    setPositions((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      const same =
        prevKeys.length === nextKeys.length &&
        nextKeys.every((key) => Math.abs((prev[key] ?? -1) - next[key]) < 0.0005);
      return same ? prev : next;
    });
  }, [prompts, scrollerRef]);

  const updateActive = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const threshold = scroller.getBoundingClientRect().top + Math.min(160, scroller.clientHeight * 0.45);
    let current: string | null = prompts[0]?.id ?? null;
    for (const prompt of prompts) {
      const element = scroller.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(prompt.id)}"]`);
      if (!element) continue;
      if (element.getBoundingClientRect().top <= threshold) current = prompt.id;
      else break;
    }
    setActiveId(current);
  }, [prompts, scrollerRef]);

  const measureRef = useRef(measure);
  const updateRef = useRef(updateActive);

  useEffect(() => {
    measureRef.current = measure;
    updateRef.current = updateActive;
    measure();
    updateActive();
  }, [measure, updateActive]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const scheduleMeasure = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measureRef.current();
      });
    };
    const onScroll = () => updateRef.current();
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(scroller);
    const body = scroller.querySelector('.conversation-body');
    if (body) observer.observe(body);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', scheduleMeasure);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [scrollerRef]);

  const jumpTo = (id: string) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const element = scroller.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const top = rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16;
    scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  };

  const hovered = hoverId ? prompts.find((prompt) => prompt.id === hoverId) ?? null : null;
  const hoveredPct = hovered ? positions[hovered.id] : undefined;

  return (
    <div className="prompt-rail" onMouseLeave={() => setHoverId(null)}>
      <div className="prompt-rail-track">
        {prompts.map((prompt) => {
          const fallback =
            prompts.length <= 1 ? 0.5 : 0.04 + (0.92 * prompt.index) / (prompts.length - 1);
          const pct = positions[prompt.id] ?? fallback;
          const active = activeId === prompt.id;
          const hover = hoverId === prompt.id;
          return (
            <button
              key={prompt.id}
              type="button"
              className={'prompt-mark' + (active ? ' is-active' : '') + (hover ? ' is-hover' : '')}
              style={{ top: `${pct * 100}%` }}
              aria-label={`跳转到第 ${prompt.index + 1} 条提示词`}
              onMouseEnter={() => setHoverId(prompt.id)}
              onFocus={() => setHoverId(prompt.id)}
              onBlur={() => setHoverId((current) => (current === prompt.id ? null : current))}
              onClick={() => jumpTo(prompt.id)}
            />
          );
        })}
      </div>
      {hovered && (
        <div
          className="prompt-tip"
          style={{ top: `clamp(120px, ${(hoveredPct ?? 0.5) * 100}%, calc(100% - 120px))` }}
        >
          <div className="prompt-tip-card">
            <div className="prompt-tip-head">
              <span>
                提示词 {hovered.index + 1}/{prompts.length}
              </span>
              <span>点击跳转</span>
            </div>
            <div className="prompt-tip-text">{hovered.text}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function QueuedMessage({ text, label, hint }: { text: string; label: string; hint: string }) {
  return (
    <article className="msg msg-user msg-queued">
      <div className="msg-bubble">
        <div className="msg-queue-flag">
          <span className="msg-queue-dot" />
          {label} · {hint}
        </div>
        <div className="msg-text">{text}</div>
      </div>
    </article>
  );
}

export function Conversation({
  messages,
  queue,
  streaming,
  opening,
  hasOlder,
  loadingOlder,
  onLoadOlder,
}: {
  messages: ChatMessage[];
  queue: PromptQueue;
  streaming: boolean;
  opening: boolean;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const anchor = useRef<number | null>(null);
  // 重试挂起的失败尝试不渲染，由输入区上方的重试提示代替
  const visible = messages.filter((message) => !message.retrying);
  const live = visible.some((message) => message.streaming);
  const queued = [
    ...queue.steering.map((text, index) => ({ key: `steering-${index}`, text, label: '引导', hint: '等待送达' })),
    ...queue.followUp.map((text, index) => ({ key: `followUp-${index}`, text, label: '排队', hint: '本轮结束后送达' })),
  ];
  const segments = useMemo(() => splitSegments(visible), [visible]);
  const prompts = useMemo<PromptEntry[]>(
    () =>
      visible
        .filter((message) => message.role === 'user')
        .map((message, index) => ({ id: message.id, index, text: promptTextOf(message) })),
    [visible],
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
    if (stick.current || nearBottom) node.scrollTop = node.scrollHeight;
  }, [messages, queue, streaming]);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || anchor.current === null) return;
    node.scrollTop = node.scrollHeight - anchor.current;
    anchor.current = null;
  }, [messages.length]);

  const load = () => {
    if (loadingOlder || !hasOlder) return;
    const node = ref.current;
    anchor.current = node ? node.scrollHeight - node.scrollTop : null;
    stick.current = false;
    onLoadOlder();
  };

  if (visible.length === 0 && queued.length === 0) {
    return (
      <div className="conversation is-empty" ref={ref}>
        <div className="empty">
          {opening ? (
            <p className="empty-hint">正在加载会话…</p>
          ) : (
            <>
              <h2>开始对话</h2>
              <p className="empty-hint">选择大模型，输入提示词，自动建立新会话。</p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={'conversation-shell' + (prompts.length > 0 ? ' has-rail' : '')}>
      <div
        className="conversation"
        ref={ref}
        onScroll={(event) => {
          const node = event.currentTarget;
          stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
          if (node.scrollTop < 80) load();
        }}
      >
        <div className="conversation-body">
          {(hasOlder || loadingOlder) && (
            <button type="button" className="conversation-more" onClick={load} disabled={loadingOlder}>
              {loadingOlder ? '正在加载更早的消息…' : '加载更早的消息'}
            </button>
          )}
          {segments.map((segment) => {
            if (segment.kind === 'process') {
              return <ProcessGroup key={segment.key} entries={segment.entries} />;
            }
            return <MessageItem key={segment.key} message={segment.message} />;
          })}
          {streaming && !live && (
            <article className="msg msg-assistant" role="status">
              <div className="msg-content msg-running">
                <span className="caret" />
                <span>正在运行…</span>
              </div>
            </article>
          )}
          {queued.map((item) => (
            <QueuedMessage key={item.key} text={item.text} label={item.label} hint={item.hint} />
          ))}
        </div>
      </div>
      {prompts.length > 0 && <ConversationRail prompts={prompts} scrollerRef={ref} />}
    </div>
  );
}
