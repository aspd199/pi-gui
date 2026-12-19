import type {
  BridgeStatus,
  ConfigFileInfo,
  ConfigRevealTarget,
  ConfigSnapshot,
  EnvReport,
  UpdateInfo,
} from '../../lib/ipc.ts';
import type { ExtensionIssue } from '../panels/SessionPanel.tsx';
import { FieldRow, Section, Toggle } from './controls.tsx';

const MAX_ISSUES_SHOWN = 10;

function updateText(update: UpdateInfo | null): string {
  if (!update) return '检查中…';
  if (update.error) return '未获取到（' + update.error + '）';
  if (!update.latest) return '—';
  return update.newer ? `可更新 → ${update.latest}` : `已是最新（${update.latest}）`;
}

function bridgeText(bridge: BridgeStatus | null): string {
  if (!bridge) return '尚未获取';
  if (bridge.error) return '出错：' + bridge.error;
  if (bridge.running) return `运行中 · pid ${bridge.pid ?? '?'} · 重启 ${bridge.restarts} 次`;
  return `未运行 · 重启 ${bridge.restarts} 次`;
}

function fileState(info: ConfigFileInfo): string {
  if (info.error) return info.exists ? `存在但无法解析：${info.error}` : `读取失败：${info.error}`;
  return info.exists ? `存在 ${info.size} 字节` : '不存在';
}

function formatIssueTime(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { hour12: false });
}

function buildDiagnosticText({
  snapshot,
  bridge,
  env,
  guiVersion,
  update,
  issues,
}: DiagnosticsSectionProps): string {
  const lines: string[] = [];
  lines.push(`pi-gui: ${guiVersion ?? '未知'}`);
  lines.push(`pi: ${snapshot.piVersion}`);
  lines.push(`pi 更新: ${updateText(update)}`);
  lines.push(`node: ${snapshot.nodeVersion}`);
  lines.push(`平台: ${env?.platform ?? '未知'}`);
  lines.push(`桥接: ${bridgeText(bridge)}`);
  lines.push(`桥接脚本: ${env?.script ?? bridge?.script ?? '未知'}`);
  lines.push(`桥接 node: ${env?.node ?? bridge?.node ?? '未知'}`);
  lines.push(`pi 入口: ${env?.pi ?? '未知'}`);
  lines.push(`agent 目录: ${snapshot.agentDir}`);
  lines.push(`gui 目录: ${snapshot.guiDir}`);
  lines.push(`日志文件: ${snapshot.logFile ?? '未启用'}`);
  lines.push(
    `gui 配置: ${snapshot.guiConfig.path}（${snapshot.guiConfig.exists ? '存在' : '不存在'}${
      snapshot.guiConfig.error ? '；' + snapshot.guiConfig.error : ''
    }）`,
  );
  lines.push('pi 内部模块:');
  for (const file of snapshot.internalModules) lines.push(`  ${file}`);
  lines.push('配置文件:');
  const configRow = (label: string, path: string, state: string) => lines.push(`  ${label}: ${path}（${state}）`);
  configRow('用户级 settings', snapshot.settings.global.path, fileState(snapshot.settings.global));
  if (snapshot.settings.project) {
    configRow('项目级 settings', snapshot.settings.project.path, fileState(snapshot.settings.project));
  } else {
    lines.push('  项目级 settings: 未打开会话');
  }
  const mcpState = (info: { exists: boolean; error: string | null }) =>
    info.error ? `错误：${info.error}` : info.exists ? '存在' : '不存在';
  configRow('用户级 mcp', snapshot.mcp.global.path, mcpState(snapshot.mcp.global));
  if (snapshot.mcp.project) {
    configRow('项目级 mcp', snapshot.mcp.project.path, mcpState(snapshot.mcp.project));
  } else {
    lines.push('  项目级 mcp: 未打开会话');
  }
  lines.push(`扩展错误: ${issues.length} 条`);
  for (const issue of issues) {
    const where = issue.extensionPath ?? '未知扩展';
    const hook = issue.hook ? ` · ${issue.hook}` : '';
    lines.push(`  [${formatIssueTime(issue.at)}]${hook} @ ${where}: ${issue.error}`);
  }
  return lines.join('\n');
}

export interface DiagnosticsSectionProps {
  snapshot: ConfigSnapshot;
  bridge: BridgeStatus | null;
  env: EnvReport | null;
  guiVersion: string | null;
  update: UpdateInfo | null;
  issues: ExtensionIssue[];
  logBusy: boolean;
  onReveal: (target: ConfigRevealTarget) => void;
  onToggleLog: (enabled: boolean) => void;
}

export function DiagnosticsSection(props: DiagnosticsSectionProps) {
  const { snapshot, bridge, env, guiVersion, update, issues, onReveal, logBusy, onToggleLog } = props;
  const recentIssues = issues.slice(-MAX_ISSUES_SHOWN);
  const project = snapshot.settings.project;
  const logEnabled = snapshot.guiConfig.log.enabled;
  const logHint = logEnabled
    ? `${snapshot.logFile ?? snapshot.guiConfig.log.file ?? ''}；壳层 trace 写入同目录 shell.log`
    : `未启用；配置保存在 ${snapshot.guiConfig.path}`;

  return (
    <>
      <Section title="版本与运行环境" note="数据来自桥接进程与桌面壳层的实时回报。">
        <FieldRow label="pi-gui" hint="桌面壳层版本">
          <span className="diag-value">{guiVersion ?? '未知'}</span>
        </FieldRow>
        <FieldRow label="pi" hint={`版本更新：${updateText(update)}`}>
          <span className="diag-value">{snapshot.piVersion}</span>
        </FieldRow>
        <FieldRow label="node" hint="桥接进程的 Node 运行时">
          <span className="diag-value">{snapshot.nodeVersion}</span>
        </FieldRow>
        <FieldRow label="平台" hint={env?.node ?? '未获取到壳层环境回报'}>
          <span className="diag-value">{env?.platform ?? '未知'}</span>
        </FieldRow>
        <FieldRow label="桥接" hint={env?.script ?? bridge?.script ?? '桥接脚本路径未知'}>
          <span className={`diag-value${bridge?.error ? ' is-error' : ''}`}>{bridgeText(bridge)}</span>
        </FieldRow>
      </Section>

      <Section title="路径" note="配置、缓存与日志文件的实际位置。">
        <FieldRow
          label="用户级配置"
          hint={`${snapshot.settings.global.path}（${fileState(snapshot.settings.global)}）`}
        >
          <button type="button" className="btn" onClick={() => onReveal('agent')}>
            打开目录
          </button>
        </FieldRow>
        <FieldRow
          label="项目级配置"
          hint={
            project
              ? `${project.path}（${fileState(project)}）`
              : '未打开会话，没有项目目录'
          }
        >
          <button
            type="button"
            className="btn"
            disabled={!project}
            onClick={() => onReveal('project')}
          >
            打开目录
          </button>
        </FieldRow>
        <FieldRow label="agent 目录" hint={snapshot.agentDir}>
          <button type="button" className="btn" onClick={() => onReveal('agent')}>
            打开
          </button>
        </FieldRow>
        <FieldRow label="gui 目录" hint={snapshot.guiDir}>
          <button type="button" className="btn" onClick={() => onReveal('gui')}>
            打开
          </button>
        </FieldRow>
        <FieldRow label="日志文件" hint={logHint}>
          <span className="diag-value">{logEnabled ? '已启用' : '未启用'}</span>
          <Toggle value={logEnabled} onChange={onToggleLog} disabled={logBusy} />
        </FieldRow>
      </Section>

      <Section title="pi 内部模块" note="配置页直接从 pi 包内加载的模块；路径取自 resolvePi 解析出的安装位置。">
        <ul className="diag-modules">
          {snapshot.internalModules.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
      </Section>

      <Section
        title="最近扩展错误"
        note={
          issues.length > MAX_ISSUES_SHOWN
            ? `共 ${issues.length} 条，显示最近 ${MAX_ISSUES_SHOWN} 条。`
            : '当前会话收到的 extension_error 事件。'
        }
      >
        {recentIssues.length === 0 ? (
          <span className="setting-empty">无</span>
        ) : (
          <ul className="diag-issues">
            {recentIssues.map((issue) => (
              <li key={issue.seq} className="diag-issue">
                <div className="diag-issue-meta">
                  {formatIssueTime(issue.at)}
                  {issue.hook ? ` · ${issue.hook}` : ''}
                </div>
                {issue.extensionPath && <div className="diag-issue-path">{issue.extensionPath}</div>}
                <div className="diag-issue-error">{issue.error}</div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="完整诊断文本" note="以上信息的纯文本汇总，可自行选中复制。">
        <textarea
          className="setting-json"
          readOnly
          rows={14}
          spellCheck={false}
          value={buildDiagnosticText(props)}
        />
      </Section>
    </>
  );
}
