import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ChatMessage } from '../state/store.ts';
import { MessageItem } from './MessageItem.tsx';

export function Conversation({
  messages,
  streaming,
  opening,
  hasOlder,
  loadingOlder,
  onLoadOlder,
}: {
  messages: ChatMessage[];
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

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
    if (stick.current || nearBottom) node.scrollTop = node.scrollHeight;
  }, [messages, streaming]);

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

  if (visible.length === 0) {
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
    <div
      className="conversation"
      ref={ref}
      onScroll={(event) => {
        const node = event.currentTarget;
        stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
        if (node.scrollTop < 80) load();
      }}
    >
      {(hasOlder || loadingOlder) && (
        <button type="button" className="conversation-more" onClick={load} disabled={loadingOlder}>
          {loadingOlder ? '正在加载更早的消息…' : '加载更早的消息'}
        </button>
      )}
      {visible.map((message) => (
        <MessageItem key={message.id} message={message} />
      ))}
    </div>
  );
}
