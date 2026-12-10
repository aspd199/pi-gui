import type { BridgeStatus, CommandInfo, EnvReport, MetaInfo, UpdateInfo } from '../../lib/ipc.ts';

function updateText(update: UpdateInfo | null): string {
  if (!update) return '检查中…';
  if (update.error) return '未获取到（' + update.error + '）';
  if (!update.latest) return '—';
  return update.newer ? `可更新 → ${update.latest}` : `已是最新（${update.latest}）`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span className="panel-key">{label}</span>
      <span className="panel-value">{value}</span>
    </>
  );
}

function CommandGroup({
  title,
  commands,
  format,
}: {
  title: string;
  commands: CommandInfo[];
  format: (name: string) => string;
}) {
  return (
    <details className="panel-group">
      <summary>
        {title} · {commands.length}
      </summary>
      {commands.length === 0 ? (
        <p className="panel-note">无</p>
      ) : (
        <ul className="panel-list">
          {commands.map((command) => (
            <li key={`${command.source}:${command.name}`}>
              <div className="panel-item-name">{format(command.name)}</div>
              {command.description && <div className="panel-item-desc">{command.description}</div>}
              {command.sourceInfo?.path && <div className="panel-item-path">{command.sourceInfo.path}</div>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function StartupPanel({
  guiVersion,
  env,
  bridge,
  piVersion,
  piShim,
  hasSession,
  meta,
  update,
}: {
  guiVersion: string | null;
  env: EnvReport | null;
  bridge: BridgeStatus | null;
  piVersion: string | null;
  piShim: string | null;
  hasSession: boolean;
  meta: MetaInfo | null;
  update: UpdateInfo | null;
}) {
  const skills = (meta?.commands ?? []).filter((command) => command.source === 'skill');
  const prompts = (meta?.commands ?? []).filter((command) => command.source === 'prompt');
  const extensionCommands = (meta?.commands ?? []).filter((command) => command.source === 'extension');

  const bridgeText = bridge?.error
    ? '出错：' + bridge.error
    : bridge?.running
      ? `运行中 · pid ${bridge.pid ?? '?'} · 重启 ${bridge.restarts} 次`
      : '未连接';

  return (
    <>
      <section className="panel-section">
        <h3 className="panel-section-title">运行环境</h3>
        <div className="panel-rows">
          <Row label="gui" value={guiVersion ?? '—'} />
          <Row label="pi" value={piVersion ?? '—'} />
          <Row label="pi 更新" value={updateText(update)} />
          <Row label="pi 入口" value={piShim ?? env?.pi ?? '—'} />
          <Row label="node" value={env ? `${env.nodeVersion ?? '未知'} · ${env.node ?? '—'}` : '—'} />
          <Row label="平台" value={env?.platform ?? '—'} />
          <Row label="桥接" value={bridgeText} />
          <Row label="桥接脚本" value={env?.script ?? bridge?.script ?? '—'} />
        </div>
      </section>

      {hasSession && (
        <section className="panel-section">
          <h3 className="panel-section-title">已加载资源</h3>
          {!meta ? (
            <p className="panel-note">正在读取…</p>
          ) : (
            <>
              <CommandGroup title="Skills" commands={skills} format={(name) => `/${name}`} />
              <CommandGroup title="Prompts" commands={prompts} format={(name) => `/${name}`} />
              <CommandGroup title="扩展命令" commands={extensionCommands} format={(name) => `/${name}`} />
            </>
          )}
        </section>
      )}
    </>
  );
}
