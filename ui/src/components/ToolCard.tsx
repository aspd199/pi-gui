import { useState } from 'react';
import type { Block } from '../state/store.ts';

type ToolBlock = Extract<Block, { kind: 'tool' }>;

function formatArgs(args: unknown): string {
  if (args == null) return '';
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

function previewArgs(args: unknown): string {
  const text = formatArgs(args).replace(/\s+/g, ' ').trim();
  return text.length > 120 ? text.slice(0, 120) + '…' : text;
}

export function ToolCard({ block }: { block: ToolBlock }) {
  const [open, setOpen] = useState(block.isError);
  const running = block.status === 'running';
  const input = formatArgs(block.args);

  return (
    <div className={'tool' + (block.isError ? ' tool-error' : '') + (running ? ' tool-running' : '')}>
      <button type="button" className="tool-head" onClick={() => setOpen((value) => !value)}>
        <span className="tool-caret">{open ? '▾' : '▸'}</span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-args">{previewArgs(block.args)}</span>
        <span className="tool-meta">
          {running ? '运行中' : block.durationMs != null ? `${(block.durationMs / 1000).toFixed(1)}s` : '完成'}
        </span>
      </button>
      {open && (input || block.output) && (
        <div className="tool-detail">
          {input && (
            <section className="tool-section">
              <div className="tool-section-label">调用参数</div>
              <pre className="tool-input">{input}</pre>
            </section>
          )}
          {block.output && (
            <section className="tool-section">
              <div className="tool-section-label">返回内容</div>
              <pre className="tool-output">{block.output}</pre>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
