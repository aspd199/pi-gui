import type { Block, ChatMessage } from '../state/store.ts';
import { Markdown } from './Markdown.tsx';
import { ToolCard } from './ToolCard.tsx';

function ThinkingBlock({ text }: { text: string }) {
  return (
    <details className="thinking">
      <summary>思考过程</summary>
      <div className="thinking-body">{text}</div>
    </details>
  );
}

function BlockView({ block, streaming }: { block: Block; streaming: boolean }) {
  if (block.kind === 'text') return <Markdown text={block.text} streaming={streaming} />;
  if (block.kind === 'thinking') return <ThinkingBlock text={block.text} />;
  return <ToolCard block={block} />;
}

export function MessageItem({ message }: { message: ChatMessage }) {
  // 用户输入按原文显示：走 Markdown 会把 d:\_temp 里的 \_ 当转义吃掉反斜杠
  if (message.role === 'user') {
    return (
      <article className="msg msg-user">
        <div className="msg-bubble">
          {message.blocks.map((block, index) => {
            const key = `${message.id}-${index}`;
            return block.kind === 'text' ? (
              <div key={key} className="msg-text">
                {block.text}
              </div>
            ) : (
              <BlockView key={key} block={block} streaming={false} />
            );
          })}
        </div>
      </article>
    );
  }

  const blocks = message.blocks.map((block, index) => (
    <BlockView key={`${message.id}-${index}`} block={block} streaming={Boolean(message.streaming)} />
  ));

  return (
    <article className={`msg msg-${message.role}`}>
      <header className="msg-author">
        <span className="msg-author-name">
          {message.role === 'toolResult' ? '工具结果' : message.model || 'pi'}
        </span>
        {message.interrupted && <span className="msg-flag">已中断</span>}
        {message.usage && message.usage.totalTokens > 0 && (
          <span className="msg-meta">
            {message.usage.input}↑ {message.usage.output}↓
          </span>
        )}
      </header>
      <div className="msg-content">
        {blocks}
        {message.errorMessage && (
          <div className="msg-error">
            <span className="msg-error-label">请求失败</span>
            <span className="msg-error-text">{message.errorMessage}</span>
          </div>
        )}
        {message.streaming && <span className="caret" />}
      </div>
    </article>
  );
}
