import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../state/store.ts';
import { MessageItem } from './MessageItem.tsx';

const PRESETS = ['解释这个项目的结构', '找到程序的入口', '帮我排查一个报错', '给这段代码补测试'];
// 默认只渲染最近这些条，几百轮之后全量挂载会明显发涩
const TAIL = 60;

export function Conversation({
  messages,
  streaming,
  onPreset,
}: {
  messages: ChatMessage[];
  streaming: boolean;
  onPreset: (text: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const anchor = useRef<number | null>(null);
  const [expanded, setExpanded] = useState(false);

  const hidden = expanded ? 0 : Math.max(0, messages.length - TAIL);
  const visible = hidden > 0 ? messages.slice(hidden) : messages;

  useEffect(() => {
    if (messages.length === 0) setExpanded(false);
  }, [messages.length]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
    if (stick.current || nearBottom) node.scrollTop = node.scrollHeight;
  }, [messages, streaming]);

  // 展开更早的消息后，把视口按原有相对位置补回去，避免内容从上方长出来顶走画面
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || anchor.current === null) return;
    node.scrollTop = node.scrollHeight - anchor.current;
    anchor.current = null;
  }, [expanded]);

  const expand = () => {
    const node = ref.current;
    anchor.current = node ? node.scrollHeight - node.scrollTop : null;
    setExpanded(true);
  };

  if (messages.length === 0) {
    return (
      <div className="conversation is-empty" ref={ref}>
        <div className="empty">
          <h2>开始对话</h2>
          <p className="empty-hint">消息写入 pi 自己的会话文件，命令行里 pi -r 也能接着聊。</p>
          <div className="presets" aria-label="开场提示">
            {PRESETS.map((text) => (
              <button type="button" key={text} onClick={() => onPreset(text)}>
                {text}
              </button>
            ))}
          </div>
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
      }}
    >
      {hidden > 0 && (
        <button type="button" className="conversation-more" onClick={expand}>
          展开更早的 {hidden} 条消息
        </button>
      )}
      {visible.map((message) => (
        <MessageItem key={message.id} message={message} />
      ))}
    </div>
  );
}
