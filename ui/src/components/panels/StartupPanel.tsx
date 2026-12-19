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

interface ResourceItem {
  key: string;
  name: string;
  description?: string | null;
  detail?: string | null;
}

function ResourceGroup({ title, items }: { title: string; items: ResourceItem[] }) {
  return (
    <details className="panel-group">
      <summary>
        {title} · {items.length}
      </summary>
      {items.length === 0 ? (
        <p className="panel-note">无</p>
      ) : (
        <ul className="panel-list">
          {items.map((item) => (
            <li key={item.key}>
              <div className="panel-item-name">{item.name}</div>
              {item.description && <div className="panel-item-desc">{item.description}</div>}
              {item.detail && <div className="panel-item-path">{item.detail}</div>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function commandItems(commands: CommandInfo[]): ResourceItem[] {
  return commands.map((command) => ({
    key: `${command.source}:${command.name}`,
    name: `/${command.name}`,
    description: command.description,
    detail: command.sourceInfo?.path ?? null,
  }));
}

function reachLabel(reach: string): string {
  return reach === 'direct' ? '直接声明' : reach;
}

const TOOL_PROVIDER_LABEL: Record<string, string> = {
  builtin: '内置',
  codemode: '内置扩展 codemode',
  'tool-search': '内置扩展 tool-search',
  extension: '扩展',
};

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
  const runtime = meta?.runtime ?? null;
  const toolItems: ResourceItem[] = (runtime?.tools ?? []).map((tool) => ({
    key: tool.name,
    name: `${tool.name}（${TOOL_PROVIDER_LABEL[tool.provider] ?? tool.provider}）`,
    description: tool.description,
  }));
  const mcpItems: ResourceItem[] = (runtime?.mcpServers ?? []).map((server) => ({
    key: server.name,
    name: server.name,
    description: [reachLabel(server.reach), server.description].filter(Boolean).join(' · '),
    detail: server.tools.length > 0 ? `工具：${server.tools.join('、')}` : null,
  }));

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
              <ResourceGroup title="Skills" items={commandItems(skills)} />
              <ResourceGroup title="Prompts" items={commandItems(prompts)} />
              <ResourceGroup title="扩展命令" items={commandItems(extensionCommands)} />
              {runtime ? (
                <>
                  <ResourceGroup title="工具" items={toolItems} />
                  <ResourceGroup title="MCP 服务器" items={mcpItems} />
                  {runtime.mcpOmitted > 0 && (
                    <p className="panel-note">另有 {runtime.mcpOmitted} 个 MCP 服务器超出提示段长度上限，未列出</p>
                  )}
                </>
              ) : (
                <p className="panel-note">工具与 MCP 服务器：会话尚未落盘，发送首条消息后可见</p>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}
