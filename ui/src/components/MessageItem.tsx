import { useState } from 'react';
import type { BashBlock, Block, ChatMessage } from '../state/store.ts';
import { IconButton } from './IconButton.tsx';
import { Check, Copy, Spinner } from './icons.tsx';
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

function BashCard({ block }: { block: BashBlock }) {
  const prefix = block.excludeFromContext ? '!!' : '!';
  const failed =
    Boolean(block.error) || (!block.cancelled && block.exitCode !== null && block.exitCode !== 0);
  const status = block.running
    ? '运行中'
    : block.cancelled
      ? '已取消'
      : block.error
        ? '失败'
        : block.exitCode !== null && block.exitCode !== 0
          ? `退出码 ${block.exitCode}`
          : '完成';
  const truncation = block.truncated
    ? block.fullOutputPath
      ? `输出已截断，完整输出：${block.fullOutputPath}`
      : block.fullOutputError
        ? `输出已截断：${block.fullOutputError}`
        : '输出已截断'
    : null;

  return (
    <div
      className={
        'bash' +
        (block.running ? ' is-running' : '') +
        (failed ? ' is-error' : '') +
        (block.cancelled ? ' is-cancelled' : '') +
        (block.excludeFromContext ? ' is-excluded' : '')
      }
    >
      <div className="bash-head">
        <span className="bash-prefix">{prefix}</span>
        <code className="bash-command" title={block.command}>
          {block.command}
        </code>
        {block.excludeFromContext && <span className="bash-flag">不进入上下文</span>}
        <span className="bash-meta">
          {block.running && <Spinner size={11} />}
          {status}
        </span>
      </div>
      {(block.output || block.running) && (
        <pre className="bash-output">
          {block.output}
          {block.running && <span className="caret" />}
        </pre>
      )}
      {block.error && <div className="bash-error">{block.error}</div>}
      {truncation && <div className="bash-note">{truncation}</div>}
    </div>
  );
}

function BlockView({ block, streaming }: { block: Block; streaming: boolean }) {
  if (block.kind === 'text') return <Markdown text={block.text} streaming={streaming} />;
  if (block.kind === 'thinking') return <ThinkingBlock text={block.text} />;
  if (block.kind === 'bash') return <BashCard block={block} />;
  return <ToolCard block={block} />;
}

export function MessageItem({ message, hideMeta = false }: { message: ChatMessage; hideMeta?: boolean }) {
  if (message.role === 'bash') {
    const block = message.blocks.find((item): item is BashBlock => item.kind === 'bash');
    if (!block) return null;
    return (
      <article className="msg msg-bash" data-msg-id={message.id}>
        <BashCard block={block} />
      </article>
    );
  }
  // 用户输入按原文显示：走 Markdown 会把 d:\_temp 里的 \_ 当转义吃掉反斜杠
  if (message.role === 'user') {
    return (
      <article className="msg msg-user" data-msg-id={message.id}>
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

  const meta = (
    <footer className="msg-author">
      <CopyButton text={copyText(message)} />
      <span className="msg-author-name">
        {message.role === 'toolResult' ? '工具结果' : message.model || 'pi'}
      </span>
      {message.interrupted && <span className="msg-flag">已中断</span>}
      {message.usage && message.usage.totalTokens > 0 && (
        <span className="msg-meta">
          {message.usage.input}↑ {message.usage.output}↓
        </span>
      )}
      {formatDuration(message.durationMs) && (
        <span className="msg-duration">{formatDuration(message.durationMs)}</span>
      )}
    </footer>
  );

  return (
    <article className={`msg msg-${message.role}`} data-msg-id={message.id}>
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
      {!hideMeta && meta}
    </article>
  );
}

function copyText(message: ChatMessage): string {
  return message.blocks
    .filter((block): block is Extract<Block, { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <IconButton
      label={copied ? '已复制' : '复制消息'}
      className="msg-copy"
      onClick={() => void copy()}
      disabled={!text}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </IconButton>
  );
}

function formatDuration(ms?: number): string | null {
  if (ms == null || ms < 0) return null;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}
