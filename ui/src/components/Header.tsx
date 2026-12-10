import { IconButton } from './IconButton.tsx';
import { ContextRing, PanelRight, PanelRightClose, ScrollText } from './icons.tsx';
import type { SessionStats } from '../lib/ipc.ts';

// 与截图同一口径：141.5K / 300.0K，千位以上保留一位小数
function compact(value: number | null): string {
  if (value === null) return '—';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
  return String(value);
}

function contextLabel(context: SessionStats['context']): string {
  if (!context) return '暂无上下文数据';
  if (context.percent === null) return '上下文占用暂不可估（压缩后需等一次模型响应）';
  return `${context.percent.toFixed(1)}% · ${compact(context.tokens)} / ${compact(context.contextWindow)} 上下文已使用`;
}

export function Header({
  title,
  cwd,
  logsOpen,
  onToggleLogs,
  sideOpen,
  onToggleSide,
  context,
  onOpenContext,
}: {
  title: string;
  cwd?: string;
  logsOpen: boolean;
  onToggleLogs: () => void;
  sideOpen: boolean;
  onToggleSide: () => void;
  context: SessionStats['context'];
  onOpenContext: () => void;
}) {
  const percent = context?.percent ?? null;

  return (
    <header className="header">
      <div className="header-leading">
        <div className="header-title">
          <div className="header-title-row">
            <h1 title={title}>{title}</h1>
          </div>
          {cwd && (
            <div className="header-path-row">
              <p title={cwd}>{cwd}</p>
            </div>
          )}
        </div>
      </div>

      <nav className="header-tools" aria-label="会话工具">
        <IconButton label="桥接日志" active={logsOpen} onClick={onToggleLogs}>
          <ScrollText />
        </IconButton>
        <IconButton
          className={'context-btn' + (percent !== null && percent >= 80 ? ' is-high' : '')}
          label={contextLabel(context)}
          onClick={onOpenContext}
        >
          <ContextRing percent={percent} />
        </IconButton>
        <IconButton label={sideOpen ? '收起右侧栏' : '展开右侧栏'} active={sideOpen} onClick={onToggleSide}>
          {sideOpen ? <PanelRightClose /> : <PanelRight />}
        </IconButton>
      </nav>
    </header>
  );
}
