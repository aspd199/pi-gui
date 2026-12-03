import type { BridgeStatus, EnvReport } from '../lib/ipc.ts';
import type { AppState } from '../state/store.ts';

export function StatusBar({
  bridge,
  env,
  piVersion,
  state,
}: {
  bridge: BridgeStatus | null;
  env: EnvReport | null;
  piVersion: string | null;
  state: AppState;
}) {
  const tokens = state.messages.reduce((sum, message) => sum + (message.usage?.totalTokens ?? 0), 0);
  const tone = bridge?.error ? 'is-bad' : bridge?.running ? 'is-ok' : 'is-idle';
  const bridgeText = bridge?.error
    ? '桥接出错'
    : bridge?.running
      ? `桥接 pid ${bridge.pid}`
      : '桥接未连接';

  return (
    <footer className="statusbar">
      <span className="status-cell status-cell--wide status-bridge" title={bridge?.error ?? undefined}>
        <span className={'dot ' + tone} />
        {bridgeText}
      </span>
      <span className="sep">·</span>
      <span className="status-cell">pi {piVersion ?? (env?.pi ? '已安装' : '未找到')}</span>
      <span className="sep">·</span>
      <span className="status-cell">node {env?.nodeVersion ?? '未知'}</span>
      {tokens > 0 && (
        <>
          <span className="sep">·</span>
          <span className="status-cell">{tokens} tok</span>
        </>
      )}
      <span className="grow" />
      <span className="status-cell status-cell--wide status-cell--end">{state.status}</span>
    </footer>
  );
}
