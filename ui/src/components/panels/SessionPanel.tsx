import type { MetaInfo, SessionStats, StartupInfo } from '../../lib/ipc.ts';

export interface ExtensionIssue {
  seq: number;
  at: number;
  extensionPath: string | null;
  hook: string | null;
  error: string;
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
}

function count(value: number): string {
  return value.toLocaleString('zh-CN');
}

// 命中率按提示 token 口径：input 已由各 provider 适配层扣除缓存部分，分母为 input + cacheRead + cacheWrite
function cacheHitRate(stats: SessionStats): string {
  const { input, cacheRead, cacheWrite } = stats.tokens;
  if (cacheRead + cacheWrite === 0) return '—（无缓存数据）';
  const promptTokens = input + cacheRead + cacheWrite;
  if (promptTokens <= 0) return '—';
  return `${((cacheRead / promptTokens) * 100).toFixed(1)}%`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span className="panel-key">{label}</span>
      <span className="panel-value">{value}</span>
    </>
  );
}

function ContextMeter({ stats }: { stats: SessionStats | null }) {
  const context = stats?.context ?? null;
  if (!context || context.tokens === null || !context.contextWindow) {
    // pi 在压缩刚结束、下一次模型响应之前拿不到估算值，如实说明而不是画 0%
    return <p className="panel-note">上下文占用暂不可估（压缩后需等一次模型响应）</p>;
  }
  const percent = context.percent ?? (context.tokens / context.contextWindow) * 100;
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="panel-meter">
      <div className="panel-meter-track">
        <div
          className={'panel-meter-fill' + (clamped >= 80 ? ' is-high' : '')}
          style={{ width: `${clamped.toFixed(1)}%` }}
        />
      </div>
      <div className="panel-meter-label">
        <span>
          {count(context.tokens)} / {count(context.contextWindow)}
        </span>
        <span>{percent.toFixed(1)}%</span>
      </div>
    </div>
  );
}

export function SessionPanel({
  title,
  cwd,
  opening,
  streaming,
  startup,
  meta,
  issues,
}: {
  title: string;
  cwd: string | null;
  opening: boolean;
  streaming: boolean;
  startup: StartupInfo | null;
  meta: MetaInfo | null;
  issues: ExtensionIssue[];
}) {
  const session = meta?.session ?? null;
  const stats = meta?.stats ?? null;
  const status = streaming
    ? '生成中'
    : session?.compacting
      ? '压缩中'
      : opening
        ? '启动中'
        : session
          ? '空闲'
          : '—';

  return (
    <>
      <section className="panel-section">
        <h3 className="panel-section-title">会话</h3>
        <div className="panel-rows">
          <Row label="名称" value={session?.sessionName ?? title} />
          <Row label="id" value={session?.sessionId ?? '—'} />
          <Row label="文件" value={session?.sessionFile ?? '—'} />
          <Row label="工作目录" value={cwd ?? '—'} />
          <Row label="消息数" value={session ? String(session.messageCount) : '—'} />
          <Row label="待处理" value={session ? String(session.pendingMessageCount) : '—'} />
          <Row label="状态" value={status} />
        </div>
      </section>

      <section className="panel-section">
        <h3 className="panel-section-title">上下文</h3>
        <ContextMeter stats={stats} />
      </section>

      <section className="panel-section">
        <h3 className="panel-section-title">统计</h3>
        {stats ? (
          <div className="panel-rows">
            <Row label="输入" value={count(stats.tokens.input)} />
            <Row label="输出" value={count(stats.tokens.output)} />
            <Row label="缓存读" value={count(stats.tokens.cacheRead)} />
            <Row label="缓存写" value={count(stats.tokens.cacheWrite)} />
            <Row label="缓存命中率" value={cacheHitRate(stats)} />
            <Row label="合计 token" value={count(stats.tokens.total)} />
            <Row label="费用" value={`$${stats.cost.toFixed(4)}`} />
            <Row label="用户消息" value={count(stats.messages.user)} />
            <Row label="助手消息" value={count(stats.messages.assistant)} />
            <Row label="工具调用" value={`${count(stats.toolCalls)} 次 / ${count(stats.toolResults)} 结果`} />
          </div>
        ) : (
          <p className="panel-note">会话统计不可用（pi 未返回 get_session_stats）</p>
        )}
      </section>

      <section className="panel-section">
        <h3 className="panel-section-title">模型与输入</h3>
        <div className="panel-rows">
          <Row label="模型" value={meta?.model ? `${meta.model.provider}/${meta.model.id}` : '—'} />
          <Row label="思考等级" value={meta?.thinkingLevel ?? '—'} />
          <Row label="自动压缩" value={session ? (session.autoCompaction ? '开' : '关') : '—'} />
          <Row label="steering" value={session?.steeringMode || '—'} />
          <Row label="follow-up" value={session?.followUpMode || '—'} />
        </div>
      </section>

      <section className="panel-section">
        <h3 className="panel-section-title">pi 进程</h3>
        <div className="panel-rows">
          <Row
            label="启动参数"
            value={startup ? (startup.args.length ? startup.args.join(' ') : '（无）') : '—'}
          />
          <Row
            label="启动耗时"
            value={startup ? `${startup.durationMs} ms · ${clock(startup.readyAt)} 就绪` : '—'}
          />
          <Row label="接回会话" value={startup ? (startup.resumed ? '是' : '否，新会话') : '—'} />
        </div>
      </section>

      {issues.length > 0 && (
        <section className="panel-section">
          <h3 className="panel-section-title">扩展错误</h3>
          <ul className="panel-list">
            {issues.map((issue) => (
              <li key={issue.seq} className="panel-issue">
                <div className="panel-item-name">
                  {clock(issue.at)}
                  {issue.hook ? ` · ${issue.hook}` : ''}
                </div>
                {issue.extensionPath && <div className="panel-item-path">{issue.extensionPath}</div>}
                <div className="panel-item-desc">{issue.error}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
